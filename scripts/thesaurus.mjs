// Tesauros para los sinónimos, los mismos que usa LibreOffice (formato MyThes):
//   español: OpenThesaurus-ES (LGPL 2.1)   inglés: WordNet (licencia de Princeton, libre)
//
//   npm run thesaurus     los descarga (unos 21 MB, una vez) a .thesaurus/
//
// `npm run dev` lo hace solo la primera vez. Sin ellos, PERFACT funciona igual pero sin sinónimos.
import { createWriteStream, existsSync, mkdirSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';

export const THES_DIR = resolve(import.meta.dirname, '..', '.thesaurus');
const BASE = 'https://raw.githubusercontent.com/LibreOffice/dictionaries/master';
const FILES = { es: `${BASE}/es/th_es_v2.dat`, en: `${BASE}/en/th_en_US_v2.dat` };

export const hasThesaurus = () => Object.keys(FILES).every((l) => existsSync(join(THES_DIR, `${l}.dat`)));

export async function installThesaurus() {
  mkdirSync(THES_DIR, { recursive: true });
  for (const [lang, url] of Object.entries(FILES)) {
    const dest = join(THES_DIR, `${lang}.dat`);
    if (existsSync(dest)) continue;
    console.log(`Descargando el tesauro (${lang}) de ${url}…`);
    const res = await fetch(url);
    if (!res.ok || !res.body) throw new Error(`La descarga falló: ${res.status} ${res.statusText}`);
    // A un archivo temporal y luego se renombra: una descarga cortada no deja un tesauro a medias.
    await pipeline(Readable.fromWeb(res.body), createWriteStream(`${dest}.part`));
    renameSync(`${dest}.part`, dest);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await installThesaurus();
  console.log(`Tesauros listos en ${THES_DIR}`);
}
