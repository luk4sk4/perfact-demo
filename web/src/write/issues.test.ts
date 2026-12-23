import { ChangeSet } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import type { Issue } from '../../../shared/types';
import { mapIssues } from './issues';

const issue = (offset: number, length: number): Issue => ({
  id: `i${offset}`,
  offset,
  length,
  message: '',
  title: '',
  replacements: [],
  category: 'correctness',
  ruleId: 'R',
  issueType: 'misspelling',
  lang: 'en',
  source: 'lt',
});

const before = 'teh cat sat on teh mat';
const issues = [issue(0, 3), issue(15, 3)];

/** Aplica cambios de CodeMirror y devuelve los offsets que sobreviven. */
function run(spec: { from: number; to?: number; insert?: string } | { from: number; to?: number; insert?: string }[]) {
  const changes = ChangeSet.of(spec, before.length);
  const after = changes.apply(EditorTextOf(before)).toString();
  return { after, out: mapIssues(issues, changes, after) };
}
import { Text } from '@codemirror/state';
const EditorTextOf = (s: string) => Text.of(s.split('\n'));

describe('mapIssues', () => {
  it('desplaza las sugerencias posteriores a la edición', () => {
    const { after, out } = run({ from: 4, insert: 'big ' });
    expect(out.map((i) => i.offset)).toEqual([0, 19]);
    expect(after.slice(19, 22)).toBe('teh');
  });

  it('descarta la sugerencia cuya palabra se edita', () => {
    expect(run({ from: 1, to: 3, insert: 'he' }).out.map((i) => i.offset)).toEqual([15]);
  });

  it('descarta la sugerencia si la palabra se alarga por el final o por el principio', () => {
    expect(run({ from: 3, insert: 'x' }).out.map((i) => i.offset)).toEqual([16]);
    expect(run({ from: 15, insert: 'x' }).out.map((i) => i.offset)).toEqual([0]);
  });

  it('la mantiene si se escribe puntuación o un espacio pegado a ella', () => {
    expect(run({ from: 3, insert: ',' }).out.map((i) => i.offset)).toEqual([0, 16]);
    expect(run({ from: 15, insert: '"' }).out.map((i) => i.offset)).toEqual([0, 16]);
  });

  it('la descarta si al borrar el espacio se pega a otra palabra', () => {
    expect(run({ from: 3, to: 4 }).out.map((i) => i.offset)).toEqual([14]);
  });

  it('admite varios cambios a la vez (aplicar todas las correcciones)', () => {
    const { out } = run([
      { from: 0, to: 3, insert: 'the' },
      { from: 8, insert: 'quietly ' },
    ]);
    expect(out.map((i) => i.offset)).toEqual([23]);
  });

  it('no crea objetos nuevos si nada se mueve', () => {
    const { out } = run({ from: before.length, insert: '!' });
    expect(out[0]).toBe(issues[0]);
  });
});
