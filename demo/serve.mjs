// Sirve demo/dist como GitHub Pages: en su subcarpeta (BASE) y con 404.html.  node demo/serve.mjs  → http://localhost:4184
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('./dist', import.meta.url));
const base = process.env.BASE ?? '';
const port = Number(process.env.PORT ?? 4184);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.pdf': 'application/pdf', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };

createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file = path.startsWith(`${base}/`) ? join(dist, normalize(path.slice(base.length))) : null;
  if (file && !file.startsWith(dist)) file = null;
  if (file && (await stat(file).catch(() => null))?.isDirectory()) {
    if (!path.endsWith('/')) return res.writeHead(301, { Location: `${path}/` }).end();
    file = join(file, 'index.html');
  }
  const body = file && (await readFile(file).catch(() => null));
  if (body) return res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
  res.writeHead(404, { 'Content-Type': TYPES['.html'] }).end(await readFile(join(dist, '404.html')));
}).listen(port, '127.0.0.1', () => console.log(`Demo en http://localhost:${port}${base}/`));
