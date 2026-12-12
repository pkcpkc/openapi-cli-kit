import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

/**
 * The docs page: Swagger UI over the served pure document (`/openapi.json`). Assets come from the installed
 * `swagger-ui-dist` when it is there (offline-friendly), else from its CDN.
 */

const CDN = 'https://cdn.jsdelivr.net/npm/swagger-ui-dist@5';

/** Where `swagger-ui-dist` keeps its static files; `null` when it is not installed. */
export function swaggerAssetsDir(): string | null {
  try {
    return path.dirname(createRequire(import.meta.url).resolve('swagger-ui-dist/package.json'));
  } catch {
    return null;
  }
}

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** The Swagger UI page for a CLI's API; `local` serves the bundle from `/docs/`, else from the CDN. */
export function docsHtml(title: string, local: boolean): string {
  const base = local ? '/docs/' : `${CDN}/`;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escape(title)} — API docs</title>
  <link rel="stylesheet" href="${base}swagger-ui.css" />
  <style>body { margin: 0; }</style>
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="${base}swagger-ui-bundle.js" charset="UTF-8"></script>
  <script>
    window.ui = SwaggerUIBundle({ url: '/openapi.json', dom_id: '#swagger-ui', deepLinking: true, displayRequestDuration: true });
  </script>
</body>
</html>
`;
}

/** One of Swagger UI's static files, read now (they never change while the server runs). */
export function swaggerAsset(dir: string, file: 'swagger-ui.css' | 'swagger-ui-bundle.js'): { contentType: string; body: Buffer } {
  return {
    contentType: file.endsWith('.css') ? 'text/css' : 'application/javascript',
    body: fs.readFileSync(path.join(dir, file)),
  };
}
