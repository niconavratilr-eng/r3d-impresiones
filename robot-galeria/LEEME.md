# Robot de la Galería STL

Cada 2 minutos revisa la Galería STL de Notion. Si una fila tiene un link (en la columna
Link o pegado como nombre) y "Perfil de referencia" vacío, la completa: nombre en español,
foto, sitio, autor, gramos, horas, licencia y categoría.

- Corre en Cloudflare Workers (plan gratis), Worker `r3d-impresiones`, rama `robot-galeria`.
- Necesita el secreto `NOTION_TOKEN` (integración "Tienda R3D") en
  Settings → Variables and Secrets del Worker (no en las variables de compilación).
- Si un link no se puede leer, la fila queda con una nota para pasársela a Claude.
