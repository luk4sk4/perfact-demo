import { describe, expect, it } from 'vitest';
import { docName, pushVersion, type Version } from './docs';
import { toDocx } from './docx';
import { type Edit, link, toggleInline, toggleLines } from './format';
import { parseStored } from './lib';
import { addRefs, assemble, dropLine, numberCitations, referenceLines, referencesEdit, splitByUse, spaced } from './refs';
import type { Ref } from './research';

const CHI: Ref = { id: 1, label: 'Chi et al. 2023', cite: 'Chi et al., 2023', reference: 'Chi, C. (2023). A.', ieee: 'C. Chi, “A,” 2023.' };
const EURO: Ref = { id: 'Eurostat/x', label: '(Eurostat, 2024)', reference: 'Eurostat. (2024). B.' };
const LEE: Ref = { id: 3, label: 'Lee 2020', reference: 'Lee, A. (2020). C.' };
const TEXT = 'Sube el paro (Eurostat, 2024). Mejora (Chi et al., 2023; Eurostat, 2024). Según Chi et al. (2023), sí (o no).';

describe('parseStored', () => {
  it('descarta lo que no tiene la forma esperada en vez de romper la página', () => {
    expect(parseStored('["a"]', [] as string[])).toEqual({ value: ['a'] });
    for (const bad of ['{"a":1}', 'null', '"x"', '{roto', null]) expect(parseStored(bad, [] as string[])).toBeNull();
    expect(parseStored('[1]', [] as string[], (v) => (v as unknown[]).every((x) => typeof x === 'string'))).toBeNull();
    expect(parseStored('null', null)).toEqual({ value: null });
  });
});

describe('referencias', () => {
  it('separa lo que ya no se cita en el texto, sin mirar la propia lista', () => {
    const { used, orphan } = splitByUse(`${TEXT}\n\n## Referencias\n\nLee, 2020`, [CHI, EURO, LEE]);
    expect(used).toEqual([CHI, EURO]);
    expect(orphan).toEqual([LEE]);
  });
  it('IEEE: números por orden de aparición, también dentro de la frase', () => {
    expect(numberCitations(TEXT, [CHI, EURO]).body).toBe('Sube el paro [1]. Mejora [2], [1]. Según Chi et al. [2], sí (o no).');
    expect(referenceLines(TEXT, [CHI, EURO, LEE], 'ieee')).toEqual(['[1] Eurostat. (2024). B.', '[2] C. Chi, “A,” 2023.']);
    expect(numberCitations('A (Chi et al., 2023; pero véase Lee, 2020).', [CHI, LEE]).body).toBe('A [1], [2].');
    expect(numberCitations('A (Chi et al., 2023; Otro, 1999).', [CHI]).body).toBe('A (Chi et al., 2023; Otro, 1999).');
  });
  it('IEEE: ninguna fuente citada se queda sin número en la lista', () => {
    const other: Ref = { ...EURO, id: 'Eurostat/y', reference: 'Eurostat. (2024). Otra.' };
    expect(numberCitations('A (Eurostat, 2024).', [EURO, other]).body).toBe('A [1], [2].');
    expect(numberCitations('A (Chi et al., 2023, p. 5).', [CHI]).body).toBe('A [1, p. 5].');
    expect(referenceLines('A (Chi et al., 2023; Otro, 1999).', [CHI], 'ieee')).toHaveLength(1);
  });
  it('un paper citado en los dos idiomas es una sola referencia, y cuenta como citado', () => {
    const es: Ref = { id: 9, label: 'F', cite: 'Florence y Lynch, 2022', reference: 'Florence (2022).' };
    const refs = addRefs([es], [{ ...es, cite: 'Florence & Lynch, 2022' }]);
    expect(refs).toHaveLength(1);
    expect(splitByUse('It works (Florence & Lynch, 2022).', refs).orphan).toEqual([]);
  });
  it('pone la lista al día sin duplicarla ni tocar lo que va detrás', () => {
    const first = referencesEdit(TEXT, [CHI, EURO], 'es')!;
    const once = TEXT + first.insert;
    expect(once).toContain('## Referencias\n\nChi, C. (2023). A.\n\nEurostat. (2024). B.\n');
    expect(referencesEdit(once, [CHI, EURO], 'es')).toBeNull();
    const withAnnex = `${once}\n## Anexo\n\nCosas.`;
    const edit = dropLine(withAnnex, EURO)!;
    const after = withAnnex.slice(0, edit.from) + edit.insert + withAnnex.slice(edit.to);
    expect(after).toContain('Chi, C. (2023). A.\n\n## Anexo\n\nCosas.');
    expect(after).not.toContain('Eurostat. (2024). B.');
  });
  it('el artículo exportado lleva título y referencias una sola vez', () => {
    const md = assemble(`${TEXT}\n\n## Referencias\n\n- *Chi, C.* (2023). A.\nZ. La mía.\n\nLee, A. (2020). C.`, [CHI, EURO, LEE], { title: 'Mi artículo', style: 'apa', lang: 'es' });
    expect(md.startsWith('# Mi artículo\n\nSube')).toBe(true);
    expect(md.match(/## Referencias/g)).toHaveLength(1);
    // La de PERFACT no se repite, la que ya no se cita se va y la escrita a mano se queda.
    expect(md.split('## Referencias')[1]).toBe('\n\nChi, C. (2023). A.\n\nEurostat. (2024). B.\n\nZ. La mía.\n');
    // Una lista escrita a mano, sin referencias de PERFACT, se respeta.
    expect(assemble('Hola.\n\nReferencias\n\nLa mía.', [], { title: '', style: 'apa', lang: 'es' })).toContain('La mía.');
  });
});

describe('formato', () => {
  const run = (t: string, e: Edit) => {
    const out = t.slice(0, e.from) + e.insert + t.slice(e.to);
    return [out, out.slice(e.select.from, e.select.to)];
  };
  it('negrita y cursiva se ponen y se quitan sin comerse una a la otra', () => {
    expect(run('hola mundo', toggleInline('hola mundo', 0, 5, '**'))).toEqual(['**hola** mundo', 'hola']);
    expect(run('**hola** mundo', toggleInline('**hola** mundo', 2, 6, '**'))).toEqual(['hola mundo', 'hola']);
    expect(run('**hola**', toggleInline('**hola**', 0, 8, '**'))).toEqual(['hola', 'hola']);
    expect(run('**hola**', toggleInline('**hola**', 2, 6, '*'))).toEqual(['***hola***', 'hola']);
    expect(run('***hola***', toggleInline('***hola***', 3, 7, '*'))).toEqual(['**hola**', 'hola']);
    expect(run('*hola*', toggleInline('*hola*', 1, 5, '*'))).toEqual(['hola', 'hola']);
  });
  it('listas, títulos y enlaces', () => {
    expect(run('a\nb', toggleLines('a\nb', 0, 3, '1. '))[0]).toBe('1. a\n2. b');
    expect(run('1. a\n2. b', toggleLines('1. a\n2. b', 0, 9, '1. '))[0]).toBe('a\nb');
    expect(run('- a', toggleLines('- a', 2, 2, '## '))[0]).toBe('## a');
    expect(run('ver esto', link('ver esto', 4, 8))).toEqual(['ver [esto](https://)', 'https://']);
  });
});

describe('versiones y nombres', () => {
  it('una versión cada diez minutos como mucho, y nunca repetida', () => {
    const v = pushVersion([], 'uno', 0);
    expect(pushVersion(v, 'dos', 60_000)).toBe(v);
    expect(pushVersion(v, 'dos', 60_000, true)).toHaveLength(2);
    expect(pushVersion(v, 'uno', 9e9)).toBe(v);
    expect(pushVersion(v, 'dos', 11 * 60_000)[0]!.text).toBe('dos');
    const many = Array.from({ length: 40 }, (_, i): Version => ({ at: i, text: 'x'.repeat(100_000) + i }));
    expect(pushVersion(many, 'nueva', 9e9).length).toBeLessThan(8);
  });
  it('sin título se llama como su primera línea', () => {
    expect(docName({ id: 'a', title: '', updated: 0 }, '\n## Sobre el paro\n\nHola')).toBe('Sobre el paro');
    expect(docName({ id: 'a', title: ' El mío ', updated: 0 }, 'x')).toBe('El mío');
  });
});

it('genera un Word válido', async () => {
  const blob = await toDocx('# T\n\nHola **mundo** y [x](https://a.b).\n\n1. a\n2. b\n\n## Referencias\n\nLee. https://a.b/c.', { title: 'T', lang: 'es' });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  expect([bytes[0], bytes[1]]).toEqual([0x50, 0x4b]); // un .docx es un zip
  expect(blob.size).toBeGreaterThan(3000);
});

it('una cita a mitad de frase no se pega a las palabras', () => {
  expect(spaced('(Lee, 2024)', ' ', 'd')).toBe('(Lee, 2024) ');
  expect(spaced('(Lee, 2024)', 'a', '.')).toBe(' (Lee, 2024)');
  expect(spaced('(Lee, 2024)')).toBe('(Lee, 2024)');
});
