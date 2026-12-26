// Robot de la Galería STL de R3D.
// Cada 2 minutos busca en Notion las filas que tienen un link pero todavía no fueron
// completadas, lee la página del modelo y llena: nombre, foto, sitio, autor, gramos,
// horas, licencia y categoría. No borra nada: solo completa campos vacíos.

const NOTION = 'https://api.notion.com/v1';
const NOTION_VERSION = '2022-06-28';
const GALERIA_DB = '427d0fd3b17a81dbb546e2130581cbec';
const CATEGORIAS = ['Hogar', 'Juguetes', 'Fútbol', 'Plantas', 'Mascotas', 'Oficios', 'Personalizable', 'Variedades'];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const POR_VUELTA = 5; // filas por corrida, para no pasar los límites gratis

export default {
  async scheduled(_ev, env, ctx) {
    ctx.waitUntil(procesar(env));
  },
  // Abrir la dirección del robot en el navegador lo hace correr una vez y muestra el resultado.
  async fetch(_req, env) {
    return json(await procesar(env));
  },
};

// ---------- Notion ----------

async function notion(env, method, path, body) {
  const r = await fetch(NOTION + path, {
    method,
    headers: {
      Authorization: `Bearer ${env.NOTION_TOKEN}`,
      'Notion-Version': NOTION_VERSION,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json();
  if (!r.ok) throw new Error(`Notion ${r.status}: ${data.message || ''}`);
  return data;
}

async function pendientes(env) {
  // Pendiente = tiene link (en la columna Link o pegado como nombre) y "Perfil de referencia" vacío.
  const res = await notion(env, 'POST', `/databases/${GALERIA_DB}/query`, {
    page_size: POR_VUELTA,
    filter: {
      and: [
        { property: 'Perfil de referencia', rich_text: { is_empty: true } },
        {
          or: [
            { property: 'Link', url: { is_not_empty: true } },
            { property: 'Modelo', title: { starts_with: 'http' } },
          ],
        },
      ],
    },
  });
  return res.results;
}

function texto(prop) {
  if (!prop) return '';
  const arr = prop.title || prop.rich_text || [];
  return arr.map((t) => t.plain_text).join('').trim();
}

async function procesar(env) {
  if (!env.NOTION_TOKEN) return { error: 'Falta el secreto NOTION_TOKEN' };
  const filas = await pendientes(env);
  const hecho = [];
  for (const fila of filas) {
    const P = fila.properties;
    const titulo = texto(P['Modelo']);
    const link = (P['Link']?.url || (titulo.startsWith('http') ? titulo.split(/\s/)[0] : '')).trim();
    if (!link) continue;
    try {
      const m = await leerModelo(link, env);
      await notion(env, 'PATCH', `/pages/${fila.id}`, { properties: propiedades(m, P, titulo) });
      hecho.push({ link, ok: true, modelo: m.nombre });
    } catch (e) {
      await notion(env, 'PATCH', `/pages/${fila.id}`, {
        properties: {
          Link: { url: link },
          'Perfil de referencia': rt('No se pudo leer automáticamente'),
          Notas: rt(`El robot no pudo leer el link (${String(e.message || e).slice(0, 150)}). Pasáselo a Claude.`),
        },
      });
      hecho.push({ link, ok: false, error: String(e.message || e) });
    }
  }
  return { revisadas: filas.length, hecho };
}

const rt = (s) => ({ rich_text: [{ text: { content: String(s).slice(0, 1900) } }] });

function propiedades(m, P, tituloActual) {
  const props = {
    Link: { url: m.link },
    Sitio: { select: { name: m.sitio } },
    'Perfil de referencia': rt(perfil(m)),
  };
  // Solo completa lo que está vacío, para no pisar lo que ustedes escribieron.
  if (!tituloActual || tituloActual.startsWith('http')) props.Modelo = { title: [{ text: { content: m.nombre.slice(0, 200) } }] };
  if (m.autor && !texto(P['Autor'])) props.Autor = rt(m.autor);
  if (m.gramos != null && P['Gramos']?.number == null) props.Gramos = { number: m.gramos };
  if (m.horas != null && P['Horas']?.number == null) props.Horas = { number: m.horas };
  if (!P['Licencia']?.select) props.Licencia = { select: { name: m.licencia } };
  if (!P['Estado']?.select) props.Estado = { select: { name: 'Para probar' } };
  if (!(P['Categoría']?.multi_select || []).length && m.categorias.length) {
    props['Categoría'] = { multi_select: m.categorias.map((name) => ({ name })) };
  }
  if (m.foto && !(P['Foto']?.files || []).length) {
    props.Foto = { files: [{ name: 'foto.jpg', type: 'external', external: { url: m.foto } }] };
  }
  if (!texto(P['Notas'])) props.Notas = rt(`Cargado por el robot.${m.licenciaTexto ? ' Licencia original: ' + m.licenciaTexto + '.' : ''}`);
  return props;
}

function perfil(m) {
  const partes = [`${m.sitio} · automático`];
  if (m.gramos != null) partes.push(`${String(m.gramos).replace('.', ',')} g`);
  if (m.horas != null) partes.push(`${String(m.horas).replace('.', ',')} h`);
  if (m.colores) partes.push(m.colores === 1 ? 'un color' : `${m.colores} colores`);
  return partes.join(' · ');
}

// ---------- Lectura de cada sitio ----------

async function leerModelo(linkCrudo, env) {
  const link = linkCrudo.trim();
  const host = new URL(link).hostname.replace(/^www\./, '');

  let m = null;
  // MakerWorld: primero su API (la página bloquea a Cloudflare con 403).
  if (host.includes('makerworld')) m = await makerworldApi(link);

  if (!m) {
    const r = await fetch(link, { headers: { 'User-Agent': UA, Accept: 'text/html', 'Accept-Language': 'es-AR,es;q=0.9,en;q=0.8' }, redirect: 'follow' });
    if (!r.ok) throw new Error(`el sitio respondió ${r.status}`);
    const html = await r.text();
    if (host.includes('makerworld')) m = makerworld(html);
    else if (host.includes('crealitycloud')) m = creality(html);
    else m = generico(html);
    if (!m || !m.nombre) m = { ...generico(html), ...(m || {}) };
  }
  if (!m.nombre) throw new Error('no encontré el nombre del modelo en la página');

  m.link = link;
  m.sitio = sitioDe(host);
  m.licencia = licencia(m.licenciaTexto);
  if (m.foto) m.foto = achicar(m.foto);
  const ai = await traducirYClasificar(m.nombre, m.descripcion || '', env);
  m.nombreOriginal = m.nombre;
  if (ai.nombre) m.nombre = ai.nombre;
  m.categorias = ai.categorias.length ? ai.categorias : categoriasPorPalabras(`${m.nombreOriginal} ${m.descripcion || ''}`);
  delete m.descripcion;
  return m;
}

function sitioDe(host) {
  if (host.includes('makerworld')) return 'MakerWorld';
  if (host.includes('crealitycloud')) return 'Creality Cloud';
  if (host.includes('printables')) return 'Printables';
  if (host.includes('thingiverse')) return 'Thingiverse';
  if (host.includes('cults3d')) return 'Cults';
  if (host.includes('thangs')) return 'Thangs';
  if (host.includes('myminifactory')) return 'MyMiniFactory';
  return 'Otro';
}

function achicar(url) {
  if (/makerworld\.bblmw\.com|pic2-cdn\.creality\.com/.test(url) && !url.includes('x-oss-process')) {
    return url + (url.includes('?') ? '&' : '?') + 'x-oss-process=image/resize,w_600/format,jpg';
  }
  return url;
}

function licencia(t) {
  if (!t) return 'Revisar';
  const s = t.toUpperCase();
  if (/\bNC\b|NONCOMMERCIAL|NON-COMMERCIAL|STANDARD DIGITAL|SDFL|PERSONAL|ALL RIGHTS|CXY-SL|STANDARD LICENSE/.test(s)) return 'Solo personal';
  if (/CC0|PUBLIC DOMAIN|CC[- ]?BY|ATTRIBUTION|GPL|MIT/.test(s)) return 'Uso comercial OK';
  return 'Revisar';
}

function scriptJSON(html, id) {
  const re = new RegExp(`<script[^>]*id=["']${id}["'][^>]*>([\\s\\S]*?)</script>`);
  const x = html.match(re);
  if (!x) return null;
  try { return JSON.parse(x[1]); } catch { return null; }
}

async function makerworldApi(link) {
  const id = (link.match(/models\/(\d+)/) || [])[1];
  if (!id) return null;
  try {
    const r = await fetch(`https://makerworld.com/api/v1/design-service/design/${id}`, {
      headers: { 'User-Agent': UA, Accept: 'application/json', 'Accept-Language': 'es-AR,es;q=0.9', Referer: link },
    });
    if (!r.ok) return null;
    return disenoMakerworld(await r.json());
  } catch {
    return null;
  }
}

function disenoMakerworld(d) {
  if (!d || !d.title) return null;
  const inst = (d.instances || []).find((i) => i.id === d.defaultInstanceId) || (d.instances || [])[0] || {};
  const seg = inst.prediction ?? d.prediction;
  const fil = inst.instanceFilaments || [];
  return {
    nombre: d.title,
    autor: d.designCreator?.name || '',
    licenciaTexto: d.license || '',
    foto: d.coverUrl || '',
    gramos: num(inst.weight ?? d.weight),
    horas: seg ? round1(seg / 3600) : null,
    colores: fil.length || null,
    descripcion: String(d.summary || '').replace(/<[^>]+>/g, ' ').slice(0, 400),
  };
}

function makerworld(html) {
  const data = scriptJSON(html, '__NEXT_DATA__');
  return disenoMakerworld(data?.props?.pageProps?.design);
}

// Nuxt guarda los datos "aplanados" (formato devalue). Esto los vuelve a armar.
function unflatten(arr) {
  const memo = new Map();
  const hyd = (i) => {
    if (typeof i !== 'number') return i;
    if (i < 0) return undefined;
    if (memo.has(i)) return memo.get(i);
    const v = arr[i];
    if (v === null || typeof v !== 'object') { memo.set(i, v); return v; }
    if (Array.isArray(v)) {
      if (typeof v[0] === 'string' && ['Reactive', 'ShallowReactive', 'Ref', 'ShallowRef', 'EmptyRef', 'EmptyShallowRef', 'NuxtError'].includes(v[0])) {
        const out = hyd(v[1]); memo.set(i, out); return out;
      }
      if (v[0] === 'Date') { memo.set(i, v[1]); return v[1]; }
      if (v[0] === 'Set' || v[0] === 'Map') { memo.set(i, null); return null; }
      const out = []; memo.set(i, out);
      for (const x of v) out.push(hyd(x));
      return out;
    }
    const out = {}; memo.set(i, out);
    for (const [k, x] of Object.entries(v)) out[k] = hyd(x);
    return out;
  };
  return hyd(0);
}

function buscar(obj, pred, prof = 0, vistos = new Set()) {
  if (!obj || typeof obj !== 'object' || prof > 25 || vistos.has(obj)) return null;
  vistos.add(obj);
  if (!Array.isArray(obj) && pred(obj)) return obj;
  for (const v of Object.values(obj)) {
    const r = buscar(v, pred, prof + 1, vistos);
    if (r) return r;
  }
  return null;
}

function creality(html) {
  const raw = scriptJSON(html, '__NUXT_DATA__');
  if (!Array.isArray(raw)) return null;
  const root = unflatten(raw);
  const g = buscar(root, (o) => typeof o.groupName === 'string');
  if (!g) return null;
  const tres = (g.model3mfList || [])[0] || {};
  const covers = g.covers || g.pcCovers || [];
  const foto = typeof covers[0] === 'string' ? covers[0] : covers[0]?.originUrl || covers[0]?.url || '';
  const seg = num(tres.printTime);
  const colores = Array.isArray(tres.colorFilament) ? tres.colorFilament.length : null;
  return {
    nombre: g.groupName,
    autor: g.userInfo?.nickName || buscar(root, (o) => typeof o.nickName === 'string')?.nickName || '',
    licenciaTexto: typeof g.license === 'string' ? g.license : g.license?.name || '',
    foto,
    gramos: num(tres.filamentWeight),
    horas: seg ? round1(seg / 3600) : null,
    colores: colores || null,
    descripcion: String(g.groupDesc || g.desc || '').replace(/<[^>]+>/g, ' ').slice(0, 400),
  };
}

function generico(html) {
  const meta = (p) => {
    const re = new RegExp(`<meta[^>]+(?:property|name)=["']${p}["'][^>]*content=["']([^"']*)`, 'i');
    const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${p}["']`, 'i');
    return decode((html.match(re) || html.match(re2) || [])[1] || '');
  };
  const titulo = meta('og:title') || decode((html.match(/<title>([^<]*)/i) || [])[1] || '');
  return {
    nombre: titulo.replace(/\s*[|\-–]\s*(Printables|Thingiverse|Cults|MakerWorld|Thangs|MyMiniFactory|Creality Cloud).*$/i, '').trim(),
    autor: meta('author') || '',
    licenciaTexto: '',
    foto: meta('og:image'),
    gramos: null,
    horas: null,
    colores: null,
    descripcion: meta('og:description').slice(0, 400),
  };
}

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const num = (x) => (x == null || x === '' || isNaN(Number(x)) ? null : round1(Number(x)));
const round1 = (x) => Math.round(x * 10) / 10;

// ---------- Nombre en español y categoría ----------

async function traducirYClasificar(nombre, descripcion, env) {
  if (!env.AI) return { nombre: '', categorias: [] };
  try {
    const prompt = `Sos el asistente de un negocio argentino de impresión 3D. Dado el título de un modelo 3D, devolvé SOLO un JSON con:
"nombre": el título traducido al español rioplatense, corto y claro (máx. 60 caracteres), sin emojis ni palabras de marketing como "best" o "new"; conservá nombres propios (Pikachu, Messi).
"categorias": una o dos de esta lista exacta: ${CATEGORIAS.join(', ')}. Juguetes = figuras, flexis, fidgets, llaveros de personajes. Personalizable = lleva nombre o texto a elección. Oficios = herramientas para cerámica, apicultura u otros oficios. Hogar = deco y utilidades de la casa. Variedades = lo que no entra en otra.
Título: ${nombre}
Descripción: ${descripcion.slice(0, 300)}`;
    const out = await env.AI.run('@cf/meta/llama-3.1-8b-instruct', { prompt, max_tokens: 120 });
    const txt = out.response || '';
    const j = JSON.parse((txt.match(/\{[\s\S]*\}/) || ['{}'])[0]);
    const cats = (j.categorias || []).filter((c) => CATEGORIAS.includes(c)).slice(0, 2);
    return { nombre: typeof j.nombre === 'string' ? j.nombre.trim() : '', categorias: cats };
  } catch {
    return { nombre: '', categorias: [] };
  }
}

function categoriasPorPalabras(t) {
  const s = t.toLowerCase();
  const out = [];
  const si = (re, c) => { if (re.test(s) && !out.includes(c)) out.push(c); };
  si(/pok[eé]mon|pikachu|flexi|fidget|dragon|drag[oó]n|toy|juguete|articulated|articulad|clicker|figure|figura/, 'Juguetes');
  si(/\bdogs?\b|\bcats?\b|perro|gato|\bpets?\b|mascota|collar|\bpaws?\b|\bpata\b|comedero|feeder/, 'Mascotas');
  si(/plant|maceta|\bpots?\b|self.?water|riego|succulent|suculenta|garden|huerta/, 'Plantas');
  si(/ceramic|cer[aá]mica|\bclay\b|arcilla|pottery|alfarer|\bbees?\b|abeja|colmena|\bhive|pollen/, 'Oficios');
  si(/f[uú]tbol|soccer|football|boca|river|messi|camiseta|jersey/, 'Fútbol');
  si(/\bname\b|nombre|custom|personaliz|\bletters?\b|\bletras?\b|\btext\b|spotify/, 'Personalizable');
  si(/vase|florero|lamp|l[aá]mpara|holder|soporte|organizer|organizador|hook|gancho|shelf|deco/, 'Hogar');
  return out.length ? out.slice(0, 2) : ['Variedades'];
}

function json(o, status = 200) {
  return new Response(JSON.stringify(o, null, 2), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
}
