// Cloudflare Pages: responde en /api/productos con la lógica de lib/productos.mjs.
// El token se carga en Cloudflare > el proyecto > Settings > Variables and Secrets (NOTION_TOKEN).
import { handler } from '../../lib/productos.mjs';
export const onRequest = ({ request, env }) => handler(request, env);
