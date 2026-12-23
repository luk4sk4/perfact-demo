// LanguageTool en tu equipo: sin límites de la API pública y sin que el texto salga de él.
//
//   npm run lt            instala (la primera vez) y arranca el servidor en el puerto 8010
//   npm run lt -- --install-only
//
// Descarga la versión estable oficial (~250 MB) de languagetool.org a .languagetool/ y la
// lanza con Java (hace falta Java 17 o posterior). PERFACT lo detecta solo: mientras este
// servidor esté arrancado lo usa, y si no, vuelve a la API pública.
import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const DIR = resolve(import.meta.dirname, '..', '.languagetool');
const ZIP_URL = 'https://languagetool.org/download/LanguageTool-stable.zip';
export const LT_PORT = Number(process.env.LT_PORT ?? 8010);

/** Ruta de languagetool-server.jar si ya está instalado. */
export function findJar() {
  if (!existsSync(DIR)) return null;
  for (const name of readdirSync(DIR)) {
    const jar = join(DIR, name, 'languagetool-server.jar');
    if (existsSync(jar)) return jar;
  }
  return null;
}

function javaMajor() {
  const r = spawnSync('java', ['-version'], { encoding: 'utf8' });
  const m = /version "(\d+)(?:\.(\d+))?/.exec(`${r.stderr}${r.stdout}`);
  if (!m) return 0;
  return m[1] === '1' ? Number(m[2]) : Number(m[1]); // "1.8" es Java 8
}

async function install() {
  mkdirSync(DIR, { recursive: true });
  const zip = join(DIR, 'languagetool.zip');
  console.log(`Descargando LanguageTool de ${ZIP_URL} (unos 250 MB)…`);
  const res = await fetch(ZIP_URL);
  if (!res.ok || !res.body) throw new Error(`La descarga falló: ${res.status} ${res.statusText}`);
  const total = Number(res.headers.get('content-length') ?? 0);
  let got = 0;
  let shown = -1;
  const progress = new TransformStream({
    transform(chunk, controller) {
      got += chunk.byteLength;
      const pct = total ? Math.floor((got / total) * 10) * 10 : -1;
      if (pct !== shown) console.log(total ? `  ${(shown = pct)} %` : `  ${Math.round(got / 1e6)} MB`);
      controller.enqueue(chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body.pipeThrough(progress)), createWriteStream(zip));

  console.log('Descomprimiendo…');
  // `tar` abre zips en Windows 10+ y macOS; en Linux suele hacer falta `unzip`.
  // En Windows se llama al tar del sistema (bsdtar): el de Git Bash toma «C:» por un host remoto.
  const tar = process.platform === 'win32' ? `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\tar.exe` : 'tar';
  let r = spawnSync(tar, ['-xf', zip, '-C', DIR], { stdio: 'inherit' });
  if (r.status !== 0) r = spawnSync('unzip', ['-q', '-o', zip, '-d', DIR], { stdio: 'inherit' });
  if (r.status !== 0) r = spawnSync('python3', ['-m', 'zipfile', '-e', zip, DIR], { stdio: 'inherit' }); // Ubuntu Server no trae unzip
  if (r.status !== 0 || !findJar()) throw new Error(`No se pudo descomprimir ${zip}. Descomprímelo a mano en ${DIR}.`);
  rmSync(zip);
  console.log('LanguageTool instalado en .languagetool/');
}

if (import.meta.main) {
  const java = javaMajor();
  if (java < 17) {
    console.error(java ? `LanguageTool necesita Java 17 o posterior (tienes Java ${java}).` : 'No encuentro Java. Instala Java 17 o posterior (https://adoptium.net).');
    process.exit(1);
  }
  try {
    if (!findJar()) await install();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  if (process.argv.includes('--install-only')) process.exit(0);

  const jar = findJar();
  console.log(`LanguageTool en http://localhost:${LT_PORT}/v2 (Ctrl+C para parar)`);
  const child = spawn('java', ['-cp', jar, 'org.languagetool.server.HTTPServer', '--port', String(LT_PORT)], { stdio: 'inherit' });
  child.on('exit', (code) => process.exit(code ?? 0));
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
}
