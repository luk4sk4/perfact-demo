// Arranca PERFACT entero: la parte de investigación (Python, research/), el servidor de Node
// (escritura + pasarela a investigación) y la web. Con `--prod` sirve la web compilada (dist/)
// desde Node en vez de Vite. Si un puerto está ocupado (otro PERFACT abierto), busca el
// siguiente libre y se lo pasa a todos, para que cada web hable con su propia API.
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { findJar, LT_PORT } from './languagetool.mjs';
import { hasThesaurus, installThesaurus } from './thesaurus.mjs';

const prod = process.argv.includes('--prod');

function isFree(port) {
  return new Promise((resolve) => {
    const s = createServer();
    s.once('error', () => resolve(false));
    s.once('listening', () => s.close(() => resolve(true)));
    s.listen(port, '127.0.0.1');
  });
}
async function freePort(from) {
  let p = from;
  while (!(await isFree(p))) p++;
  return p;
}

// Los tesauros de los sinónimos (unos 21 MB) se bajan la primera vez; sin red, se sigue sin ellos.
if (!hasThesaurus()) await installThesaurus().catch((e) => console.warn(`Sin sinónimos: ${e.message}`));

const apiPort = process.env.API_PORT ? Number(process.env.API_PORT) : await freePort(8787);
const researchPort = process.env.PERFACT_PORT ? Number(process.env.PERFACT_PORT) : await freePort(8471);
const env = { ...process.env, API_PORT: String(apiPort), PERFACT_PORT: String(researchPort) };
if (prod) env.NODE_ENV = 'production';

const procs = [
  ['research', 'gray', 'uv run --project research perfact'],
  ['api', 'blue', prod ? 'tsx server/index.ts' : 'node --watch-path=server --watch-path=shared --import tsx server/index.ts'],
];
if (!prod) procs.push(['web', 'green', 'vite']);
// Si LanguageTool está instalado en el equipo y nadie lo ha arrancado ya, se arranca también.
if (!process.env.LT_URL && findJar() && (await isFree(LT_PORT))) procs.push(['lt', 'gray', 'node scripts/languagetool.mjs']);

const url = prod ? `http://127.0.0.1:${apiPort}` : `http://127.0.0.1:${process.env.PORT ?? 5173}`;
console.log(`\n  PERFACT en ${url}\n`);

// Una sola cadena (y no una lista de argumentos) porque en Windows `npx` necesita shell.
const cmd = `npx concurrently -k -n ${procs.map((p) => p[0]).join(',')} -c ${procs.map((p) => p[1]).join(',')} ${procs
  .map((p) => `"${p[2]}"`)
  .join(' ')}`;
const child = spawn(cmd, { stdio: 'inherit', env, shell: true });
child.on('exit', (code) => process.exit(code ?? 0));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));

// PERFACT_OPEN (start.ps1, start.sh): abre el navegador en cuanto la investigación y la web contestan.
if (process.env.PERFACT_OPEN) {
  const up = (u) => fetch(u).then((r) => r.ok, () => false);
  for (let i = 0; i < 240 && !(await up(`http://127.0.0.1:${researchPort}/api/status`) && (await up(`${url}/favicon.svg`))); i++) await new Promise((r) => setTimeout(r, 500));
  const [bin, ...args] = process.platform === 'win32' ? ['cmd', '/c', 'start', '', url] : process.platform === 'darwin' ? ['open', url] : ['xdg-open', url];
  spawn(bin, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); // sin escritorio no hay navegador que abrir
}
