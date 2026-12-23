// La demo completa en demo/dist: la portada (demo/site) y la aplicación (app/) con el servidor de mentira.
// En GitHub Pages vive en una subcarpeta: BASE=/perfact-demo
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const dist = join(here, 'dist');
await build({ configFile: join(here, 'vite.config.ts'), mode: 'demo', logLevel: 'warn' });

// Pages solo sirve archivos: cada dirección de la aplicación necesita el suyo para poder recargar o compartirla.
const ids = [1, 2, 3, 4, 5, 6, 7, 8, 11, 12, 13, 14, 15, 16];
const pages = ['preguntar', 'pregunta/1', 'buscar', 'biblioteca', 'faltan', 'tablas', 'tablas/1', 'grafo', 'grafo/1', 'alertas', 'ajustes', ...ids.map((i) => `paper/${i}`)];
for (const p of pages) {
  mkdirSync(join(dist, 'app', p), { recursive: true });
  cpSync(join(dist, 'app/index.html'), join(dist, 'app', p, 'index.html'));
}

cpSync(join(here, 'site'), dist, { recursive: true });
mkdirSync(join(dist, 'fonts'), { recursive: true });
for (const [pkg, file] of [['besley', 'besley-latin-wght-normal'], ['besley', 'besley-latin-wght-italic'], ['libre-franklin', 'libre-franklin-latin-wght-normal']])
  cpSync(join(root, `node_modules/@fontsource-variable/${pkg}/files/${file}.woff2`), join(dist, 'fonts', `${file}.woff2`));

// El logotipo es el de la aplicación (components/marks.tsx), no una copia.
const marks = readFileSync(join(root, 'web/src/components/marks.tsx'), 'utf8');
const svg = /<svg viewBox="0 -4 388 154"[\s\S]*?<\/svg>/.exec(marks)[0]
  .replace(/className=\{className\} aria-hidden/, 'class="logo" role="img" aria-label="PERFACT"')
  .replace('{WORD}', `"${/const WORD =\s*'([^']+)'/.exec(marks)[1]}"`)
  .replace('{CARET_A}', `"${/const CARET_A =\s*'([^']+)'/.exec(marks)[1]}"`)
  .replaceAll('strokeLinecap', 'stroke-linecap').replaceAll('strokeLinejoin', 'stroke-linejoin').replaceAll('strokeWidth', 'stroke-width');
for (const f of ['index.html', '404.html']) {
  const base = `${process.env.BASE ?? ''}/`;
  writeFileSync(join(dist, f), readFileSync(join(here, 'site', f), 'utf8').replace('<!-- logo -->', svg).replaceAll('%BASE%', base));
}
cpSync(join(root, 'web/public/favicon.svg'), join(dist, 'favicon.svg'));
writeFileSync(join(dist, '.nojekyll'), '');
console.log(`Demo en ${dist}`);
