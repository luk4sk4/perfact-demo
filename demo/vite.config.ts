import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/** La web de siempre con el servidor de mentira cargado antes que nada, y sin permiso para conectarse a otro sitio. */
const demo: Plugin = {
  name: 'demo',
  enforce: 'pre',
  transform(code, id) {
    if (id.replaceAll('\\', '/').endsWith('/web/src/main.tsx')) return `import ${JSON.stringify(here('./mock.ts'))};\n${code}`;
  },
  transformIndexHtml: {
    order: 'post',
    handler(html) {
      const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash('sha256').update(m[1]!).digest('base64')}'`);
      const csp = [
        "default-src 'self'",
        `script-src 'self' 'wasm-unsafe-eval' ${inline.join(' ')}`,
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "font-src 'self' data:",
        "worker-src 'self' blob:",
        "connect-src 'self' data: blob:",
        "form-action 'none'",
        "base-uri 'none'",
      ].join('; ');
      return html
        .replace('<title>PERFACT</title>', '<title>PERFACT, demo con datos inventados</title>')
        .replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />\n    <meta name="robots" content="noindex" />`);
    },
  },
};

export default defineConfig({
  root: here('../web'),
  mode: 'demo',
  base: `${process.env.BASE ?? ''}/app/`,
  plugins: [demo, react(), tailwindcss()],
  build: { outDir: here('./dist/app'), emptyOutDir: true, chunkSizeWarningLimit: 1500 },
});
