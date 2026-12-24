// Puente Notion -> tienda. Lee la base "Productos" de R3D · Central y la devuelve
// en un formato simple para la web. El token (NOTION_TOKEN) vive en la configuración del hosting
// (Cloudflare o Netlify), nunca en el navegador. Lo usan functions/api/productos.js y netlify/functions/productos.mjs.
const DB = '427d0fd3b17a81c78713f1fc3eace865';

const txt = p => (p?.title || p?.rich_text || []).map(t => t.plain_text).join('').trim();
const num = p => p?.type === 'number' ? p.number
  : p?.type === 'formula' ? (p.formula?.number ?? null)
  : p?.type === 'rollup' ? (p.rollup?.number ?? null) : null;
const sel = p => p?.select?.name || '';
const multi = p => (p?.multi_select || []).map(o => o.name);
const chk = p => !!p?.checkbox;
const files = p => (p?.files || []).map(f => f.file?.url || f.external?.url).filter(Boolean);

export async function handler(req, env = {}) {
  const token = env.NOTION_TOKEN;
  if (!token) return Response.json({ error: 'Falta NOTION_TOKEN' }, { status: 500 });
  const items = [];
  let cursor;
  try {
    do {
      const r = await fetch(`https://api.notion.com/v1/databases/${DB}/query`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Notion-Version': '2022-06-28', 'Content-Type': 'application/json' },
        body: JSON.stringify({ page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) })
      });
      if (!r.ok) return Response.json({ error: `Notion respondió ${r.status}` }, { status: 502 });
      const j = await r.json();
      for (const pg of j.results) {
        const P = pg.properties;
        items.push({
          id: txt(P['ID web']),
          nombre: txt(P['Nombre']),
          linea: sel(P['Línea']),
          mundo: sel(P['Mundo']),
          tipo: sel(P['Tipo']),
          ocasiones: multi(P['Ocasiones']),
          vendidos: num(P['Vendidos']),
          sub: sel(P['Subsección']),
          precio: num(P['Precio']),
          desde: chk(P['Precio desde']),
          estado: sel(P['Estado']),
          stock: num(P['Stock disponible']),
          visible: chk(P['Visible en la web']),
          nuevo: chk(P['Nuevo']),
          destacado: chk(P['Destacado']),
          descripcion: txt(P['Descripción']),
          material: multi(P['Material']),
          fotos: files(P['Fotos']),
          stl: P['STL']?.url || '',
          archivo: P['Archivo laminado']?.url || ''
        });
      }
      cursor = j.has_more ? j.next_cursor : undefined;
    } while (cursor);
  } catch (e) {
    return Response.json({ error: 'No se pudo leer Notion' }, { status: 502 });
  }
  return Response.json(items, {
    headers: {
      'Cache-Control': 'public, max-age=0, must-revalidate',
      'Netlify-CDN-Cache-Control': 'public, s-maxage=60, stale-while-revalidate=300'
    }
  });
}
