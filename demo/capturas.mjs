// Las capturas del README y de la portada, sacadas de la demo compilada (npm run demo antes).  node demo/capturas.mjs
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from '@playwright/test';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const base = process.env.BASE ?? '';
const url = `http://localhost:4185${base}/`;
const server = spawn(process.execPath, [here('serve.mjs')], { env: { ...process.env, PORT: '4185' } });
await new Promise((r) => server.stdout.once('data', r));
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : 'chrome') });
const desk = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5, reducedMotion: 'reduce' };

/** Playwright solo guarda PNG o JPEG: a WebP lo pasa el propio navegador. */
async function save(page, name) {
  const png = await page.screenshot();
  if (name.endsWith('.png')) return writeFileSync(here(`site/img/${name}`), png);
  const blank = await browser.newPage();
  const webp = await blank.evaluate(async (b64) => {
    const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const c = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height });
    c.getContext('2d').drawImage(img, 0, 0);
    return c.toDataURL('image/webp', 0.86).split(',')[1];
  }, png.toString('base64'));
  writeFileSync(here(`site/img/${name}`), Buffer.from(webp, 'base64'));
  await blank.close();
}
async function shot(name, options, path, act = async () => {}) {
  const page = await (await browser.newContext(options)).newPage();
  await page.goto(url + path);
  await page.waitForLoadState('networkidle');
  await act(page);
  await page.waitForTimeout(700);
  await save(page, name);
  await page.context().close();
}
const sources = async (page) => {
  if (page.viewportSize().width < 1024) await page.getByRole('button', { name: 'Reescribir', exact: true }).click();
  await page.getByRole('tab', { name: 'Fuentes' }).click();
  await page.getByRole('button', { name: 'Buscar fuentes' }).click();
  await page.locator('#pane-sources .claim').first().waitFor({ timeout: 15_000 });
};
const wide = { ...desk, viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 };
await Promise.all([
  shot('escribir.webp', desk, 'app/', sources),
  shot('movil.webp', { ...devices['Pixel 7'], viewport: { width: 390, height: 780 }, deviceScaleFactor: 2 }, 'app/', sources),
  shot('pregunta.webp', desk, 'app/pregunta/1/'),
  shot('paper.webp', desk, 'app/paper/1/', (p) => p.getByText('INVENTED PAPER').first().waitFor()),
  shot('tabla.webp', desk, 'app/tablas/1/'),
  shot('grafo.webp', desk, 'app/grafo/1/'),
  shot('portada.png', wide, ''),
]);
await browser.close();
server.kill();
