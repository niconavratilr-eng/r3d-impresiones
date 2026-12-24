// Netlify: usa la misma lógica que Cloudflare (lib/productos.mjs).
import { handler } from '../../lib/productos.mjs';
export default (req) => handler(req, process.env);
export const config = { path: ['/api/productos', '/.netlify/functions/productos'] };
