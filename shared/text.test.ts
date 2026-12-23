import { describe, expect, it } from 'vitest';
import {
  applyReplacements,
  batchBySize,
  countWords,
  detectLang,
  fileNameFor,
  mergeIssues,
  narrowEdit,
  parasToSegments,
  scoreText,
  sentenceAround,
  splitParagraphs,
} from './text';
import type { Category, Issue } from './types';

const issue = (offset: number, length: number, category: Category = 'correctness', source: 'lt' | 'ai' = 'lt'): Issue => ({
  id: `${source}${offset}`,
  offset,
  length,
  message: '',
  title: '',
  replacements: [],
  category,
  ruleId: 'R',
  issueType: 'misspelling',
  lang: 'en',
  source,
});

describe('detectLang', () => {
  it('distingue inglés y español', () => {
    expect(detectLang('I think that the report is ready for review')).toBe('en');
    expect(detectLang('Creo que el informe está listo para revisar')).toBe('es');
    expect(detectLang('¿Mañana?')).toBe('es');
    expect(detectLang('OK 123')).toBeNull();
  });
});

describe('splitParagraphs', () => {
  it('etiqueta cada párrafo con su idioma y conserva los offsets', () => {
    const text = 'Hola, ¿qué tal estás?\n\nThe weather is nice and I like it.\nOK';
    const paras = splitParagraphs(text, null);
    expect(paras.map((p) => p.lang)).toEqual(['es', 'en', 'en']); // "OK" hereda del anterior
    for (const p of paras) expect(text.slice(p.offset, p.offset + p.text.length)).toBe(p.text);
    expect(parasToSegments(paras).map((s) => s.lang)).toEqual(['es', 'en']);
  });

  it('respeta el idioma forzado e ignora los párrafos vacíos', () => {
    expect(splitParagraphs('uno dos\n\n  \ntres', 'en').map((p) => p.lang)).toEqual(['en', 'en']);
    expect(splitParagraphs('\n\n  \n', null)).toEqual([]);
  });

  it('parte por frases una línea más larga que el máximo, sin perder texto', () => {
    const line = 'Esta es una frase de prueba. '.repeat(40).trim();
    const paras = splitParagraphs(line, 'es', 200);
    expect(paras.length).toBeGreaterThan(4);
    expect(paras.every((p) => p.text.length <= 200)).toBe(true);
    expect(paras.map((p) => p.text).join('')).toBe(line);
    for (const p of paras) expect(line.slice(p.offset, p.offset + p.text.length)).toBe(p.text);
    expect(paras[0]!.text.trimEnd().endsWith('.')).toBe(true);
  });
});

describe('batchBySize', () => {
  it('agrupa hasta el tamaño máximo y deja solo al que no cabe', () => {
    const items = ['aaaa', 'bbbb', 'cccccccccccccccc', 'dd'].map((text) => ({ text }));
    expect(batchBySize(items, 12).map((b) => b.map((x) => x.text[0]).join(''))).toEqual(['ab', 'c', 'd']);
  });
});

describe('mergeIssues', () => {
  it('ordena por posición', () => {
    expect(mergeIssues([issue(10, 2), issue(0, 3)]).map((i) => i.offset)).toEqual([0, 10]);
  });
  it('ante un solape, gana la corrección y después las reglas frente a la IA', () => {
    expect(mergeIssues([issue(0, 10, 'clarity'), issue(4, 3, 'correctness')]).map((i) => i.category)).toEqual(['correctness']);
    expect(mergeIssues([issue(0, 5, 'correctness', 'ai'), issue(0, 5, 'correctness', 'lt')]).map((i) => i.source)).toEqual(['lt']);
  });
  it('no toca los que solo se rozan', () => {
    expect(mergeIssues([issue(0, 3), issue(3, 2)]).length).toBe(2);
  });
});

describe('narrowEdit', () => {
  const apply = (quote: string, fix: string) => {
    const n = narrowEdit(quote, fix);
    return { ...n, bad: quote.slice(n.start, n.end), result: quote.slice(0, n.start) + n.value + quote.slice(n.end) };
  };
  it('se queda con las palabras que cambian', () => {
    const r = apply('that everybody read it before', 'that everybody reads it before');
    expect(r.bad).toBe('read');
    expect(r.value).toBe('reads');
  });
  it('conserva una palabra vecina cuando solo se añade o solo se quita', () => {
    const add = apply('explained me the problem', 'explained to me the problem');
    expect(add.bad).not.toBe('');
    expect(add.result).toBe('explained to me the problem');
    const del = apply('pienso de que viene', 'pienso que viene');
    expect(del.bad).not.toBe('');
    expect(del.value).not.toBe('');
    expect(del.result).toBe('pienso que viene');
  });
  it('funciona si cambia toda la cita o la primera palabra', () => {
    expect(apply('Haber si', 'A ver si')).toMatchObject({ bad: 'Haber', value: 'A ver' });
    expect(apply('teh', 'the')).toMatchObject({ bad: 'teh', value: 'the' });
  });
});

describe('applyReplacements', () => {
  it('aplica varias sustituciones sin romper offsets', () => {
    const text = 'teh cat sat on teh mat';
    const out = applyReplacements(text, [
      { offset: 0, length: 3, value: 'the' },
      { offset: 15, length: 3, value: 'the' },
    ]);
    expect(out).toBe('the cat sat on the mat');
  });

  it('salta sustituciones solapadas', () => {
    expect(
      applyReplacements('abcdef', [
        { offset: 0, length: 4, value: 'X' },
        { offset: 2, length: 3, value: 'Y' },
      ]),
    ).toBe('abYf');
  });
});

describe('scoreText', () => {
  it('da 100 sin fallos y baja con ellos', () => {
    expect(scoreText(100, [])).toBe(100);
    expect(scoreText(100, [{ category: 'correctness' }])).toBe(90);
    expect(scoreText(100, Array(8).fill({ category: 'correctness' }))).toBeLessThan(50);
    expect(scoreText(100, [{ category: 'clarity' }])).toBeGreaterThan(90);
  });
  it('cuenta palabras en los dos idiomas', () => {
    expect(countWords("It's a niño's toy — ¿vale?")).toBe(5);
  });
});

describe('fileNameFor', () => {
  it('usa las primeras palabras de la primera línea, sin tildes ni marcas', () => {
    expect(fileNameFor('\n# Informe de la práctica 3: sensores ¿qué medimos?\nresto', 'md')).toBe('informe-de-la-practica-3-sensores.md');
  });
  it('sin texto, la fecha', () => {
    expect(fileNameFor('  \n', 'md', new Date('2026-12-16T10:00:00Z'))).toBe('perfact-2026-12-16.md');
  });
  it('solo signos cuenta como vacío', () => {
    expect(fileNameFor('¡¡¡ — !!!', 'md', new Date('2026-12-16T10:00:00Z'))).toBe('perfact-2026-12-16.md');
  });
});

describe('sentenceAround', () => {
  const text = 'Primera frase. En el primer bloque surge un problema. ¿Y luego?\nOtra línea sin punto';
  const around = (word: string) => {
    const i = text.indexOf(word);
    const r = sentenceAround(text, i, i + word.length);
    return text.slice(r.from, r.to);
  };
  it('va del final de la frase anterior a su punto', () => {
    expect(around('problema')).toBe('En el primer bloque surge un problema.');
    expect(around('Primera')).toBe('Primera frase.');
    expect(around('luego')).toBe('¿Y luego?');
    expect(around('línea')).toBe('Otra línea sin punto');
  });
});
