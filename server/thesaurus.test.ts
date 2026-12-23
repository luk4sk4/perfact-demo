import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

// Tesauros de juguete en el formato de LibreOffice: el español en ISO-8859-1, como el real.
let th: typeof import('./thesaurus');
beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfact-thes-'));
  writeFileSync(
    join(dir, 'es.dat'),
    Buffer.from('ISO8859-1\nproblema|2\n-|apuro|dificultad|aprieto\n-|papelón\nrico|1\n-|adinerado|pudiente\n', 'latin1'),
  );
  writeFileSync(
    join(dir, 'en.dat'),
    'UTF-8\nresult|2\n(noun)|outcome|effect|event (generic term)\n(noun)|solution|answer\nhappy|1\n(adj)|glad|unhappy (antonym)\n',
  );
  process.env.THESAURUS_DIR = dir;
  th = await import('./thesaurus');
});

const words = (w: string, lang: 'es' | 'en') => th.synonyms(w, lang).groups.map((g) => g.words);

describe('sinónimos', () => {
  it('lee el tesauro en ISO-8859-1 y agrupa por sentido', () => {
    expect(words('problema', 'es')).toEqual([['apuro', 'dificultad', 'aprieto'], ['papelón']]);
  });
  it('del plural o el femenino va a la forma de diccionario y la devuelve igual', () => {
    expect(words('problemas', 'es')).toEqual([['apuros', 'dificultades', 'aprietos'], ['papelones']]);
    expect(words('Ricas', 'es')).toEqual([['Adineradas', 'Pudientes']]);
    expect(th.synonyms('problemas', 'es').lemma).toBe('problema');
  });
  it('en inglés quita hiperónimos y antónimos y junta los sentidos de la misma categoría', () => {
    expect(th.synonyms('results', 'en').groups).toEqual([{ pos: 'sustantivo', words: ['outcomes', 'effects', 'solutions', 'answers'] }]);
    expect(words('happy', 'en')).toEqual([['glad']]);
  });
  it('sin entrada o con algo que no es una palabra, vacío', () => {
    expect(th.synonyms('xyzzy', 'es').groups).toEqual([]);
    expect(th.synonyms('a|b', 'es').groups).toEqual([]);
    expect(th.topSynonyms('problema', 'es', 2)).toEqual(['apuro', 'dificultad']);
  });
});
