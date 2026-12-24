// Cloudflare Pages: responde en /api/pedido con la lógica de lib/pedido.mjs.
// El token se carga en Cloudflare > el proyecto > Settings > Variables and Secrets (NOTION_TOKEN).
import { handler } from '../../lib/pedido.mjs';
export const onRequest = ({ request, env }) => handler(request, env);
