// Tienda -> Notion. Cuando el cliente toca "Enviar por WhatsApp", la tienda manda acá
// el pedido y esta función crea una fila en "Pedidos" (Cola de producción) por cada producto.
// El token (NOTION_TOKEN) vive en la configuración del hosting, nunca en el navegador.
const PRODUCTOS = '427d0fd3b17a81c78713f1fc3eace865';
const PEDIDOS = '427d0fd3b17a81c783ccc013eb84c4c6';
// A quién avisa Notion cuando entra un pedido (usuarios del espacio de trabajo).
const AVISAR = ['427d872b-594c-8136-9928-0002c22a1340']; // Nicolas Navratil Repetto

const H = token => ({ Authorization: `Bearer ${token}`, 'Notion-Version': '2022-06-28', 'Content-Type': 'application/json' });
const txt = p => (p?.title || p?.rich_text || []).map(t => t.plain_text).join('').trim();
const slug = t => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const cut = (s, n) => String(s ?? '').replace(/[\u0000-\u0009\u000b-\u001f]/g, '').trim().slice(0, n);
const rt = s => (s ? [{ type: 'text', text: { content: s.slice(0, 1900) } }] : []);

async function mapaProductos(token) {
  const m = {};
  let cursor;
  do {
    const r = await fetch(`https://api.notion.com/v1/databases/${PRODUCTOS}/query`, {
      method: 'POST', headers: H(token),
      body: JSON.stringify({ page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) })
    });
    if (!r.ok) throw new Error('productos ' + r.status);
    const j = await r.json();
    for (const pg of j.results) {
      const id = txt(pg.properties['ID web']) || slug(txt(pg.properties['Nombre']));
      if (id) m[id] = pg.id;
    }
    cursor = j.has_more ? j.next_cursor : undefined;
  } while (cursor);
  return m;
}

export async function handler(req, env = {}) {
  if (req.method !== 'POST') return new Response('Solo POST', { status: 405 });
  const token = env.NOTION_TOKEN;
  if (!token) return Response.json({ error: 'Falta NOTION_TOKEN' }, { status: 500 });

  // Solo aceptamos pedidos que vengan de la propia tienda.
  // (mismo dominio que la función: sirve en Netlify, en Cloudflare y en un dominio propio)
  const origin = req.headers.get('origin') || '';
  let mismo = !origin;
  try { mismo = mismo || new URL(origin).host === new URL(req.url).host; } catch {}
  if (!mismo) return Response.json({ error: 'Origen no permitido' }, { status: 403 });

  let b;
  try { b = JSON.parse(await req.text()); } catch { return Response.json({ error: 'JSON inválido' }, { status: 400 }); }
  if (b.web) return Response.json({ ok: true }); // trampa para bots
  const items = Array.isArray(b.items) ? b.items.slice(0, 30) : [];
  const cliente = cut(b.nombre, 80);
  const codigo = cut(b.codigo, 12).replace(/[^A-Z0-9-]/gi, '');
  if (!items.length || !cliente || !codigo) return Response.json({ error: 'Faltan datos' }, { status: 400 });

  const entrega = /env/i.test(b.entrega || '') ? 'Envío' : 'Retiro en el taller';
  const pago = /mercado/i.test(b.pago || '') ? 'Mercado Pago' : /efectivo/i.test(b.pago || '') ? 'Efectivo' : 'Transferencia';
  const nota = cut(b.nota, 600);
  // descuento por cantidad que calculó la tienda (tope 30 % para que nadie lo infle a mano)
  const dcto = Math.max(0, Math.min(30, parseInt(b.descuento, 10) || 0));

  let mapa = {};
  try { mapa = await mapaProductos(token); } catch { /* si falla, el pedido entra igual sin vincular */ }

  const creados = [];
  for (const [i, it] of items.entries()) {
    const nombre = cut(it.nombre, 120) || 'Producto';
    const qty = Math.max(1, Math.min(99, parseInt(it.cantidad, 10) || 1));
    const unit = Number.isFinite(+it.unitario) && it.unitario !== null ? Math.max(0, Math.min(1e8, +it.unitario)) : null;
    const det = (Array.isArray(it.detalles) ? it.detalles : []).map(d => cut(d, 200)).filter(Boolean).join('\n');
    const detalles = [det, i === 0 && dcto ? `Descuento por cantidad: ${dcto} %` : '', i === 0 && nota ? 'Aclaraciones: ' + nota : ''].filter(Boolean).join('\n');
    const pid = mapa[cut(it.id, 80)];
    const props = {
      'Pedido': { title: rt(`${codigo} · ${nombre}`) },
      'Código': { rich_text: rt(codigo) },
      'Cliente': { rich_text: rt(cliente) },
      'Cantidad': { number: qty },
      'Detalles': { rich_text: rt(detalles) },
      'Estado': { status: { name: 'Nuevo' } },
      'Entrega': { select: { name: entrega } },
      'Pago': { select: { name: pago } },
      'Origen': { select: { name: 'Tienda web' } },
      ...(unit !== null ? { 'Total': { number: Math.round(unit * qty * (1 - dcto / 100)) } } : {}),
      ...(pid ? { 'Producto': { relation: [{ id: pid }] } } : {}),
      // Solo la primera fila avisa, para no mandar una notificación por producto.
      ...(i === 0 ? { 'Avisar a': { people: AVISAR.map(id => ({ object: 'user', id })) } } : {})
    };
    const children = i === 0 ? [{
      object: 'block', type: 'callout',
      callout: {
        icon: { type: 'emoji', emoji: '🛒' },
        rich_text: [
          ...AVISAR.map(id => ({ type: 'mention', mention: { type: 'user', user: { id } } })),
          { type: 'text', text: { content: ` Pedido nuevo desde la tienda: ${codigo} de ${cliente} (${items.length} producto${items.length > 1 ? 's' : ''}).` } }
        ]
      }
    }] : [];
    const crear = (pr, ch) => fetch('https://api.notion.com/v1/pages', {
      method: 'POST', headers: H(token),
      body: JSON.stringify({ parent: { database_id: PEDIDOS }, properties: pr, children: ch })
    });
    let r = await crear(props, children);
    // Si Notion no deja avisar (permisos de usuarios), el pedido entra igual sin el aviso.
    if (!r.ok && i === 0) { const { 'Avisar a': _, ...sin } = props; r = await crear(sin, []); }
    if (!r.ok) {
      const e = await r.text();
      return Response.json({ error: `Notion respondió ${r.status}`, detalle: e.slice(0, 300), creados }, { status: 502 });
    }
    creados.push((await r.json()).id);
  }
  return Response.json({ ok: true, codigo, filas: creados.length });
}
