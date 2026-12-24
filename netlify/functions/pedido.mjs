// Netlify: usa la misma lógica que Cloudflare (lib/pedido.mjs).
import { handler } from '../../lib/pedido.mjs';
export default (req) => handler(req, process.env);
export const config = { path: ['/api/pedido', '/.netlify/functions/pedido'] };
