import { describe, expect, it } from 'vitest';
import { hash, merge } from './sync';

const j = JSON.stringify;

describe('merge: cambió aquí y en otro sitio', () => {
  it('se queda el texto de aquí y devuelve el otro para guardarlo como versión', () => {
    expect(merge('doc.a.text', j('Mío'), j('Suyo'))).toEqual({ value: j('Mío'), replaced: 'Suyo' });
  });
  it('un texto vacío no gana a uno escrito, ni hace versión', () => {
    expect(merge('doc.a.text', j(' '), j('Suyo'))).toEqual({ value: j('Suyo') });
    expect(merge('doc.a.text', j('Mío'), j('')).replaced).toBeUndefined();
  });
  it('borrado allí pero escrito aquí: vuelve', () => {
    expect(merge('doc.a.text', j('Mío'), null)).toEqual({ value: j('Mío') });
  });
  it('las versiones se suman, de nueva a vieja y sin repetir', () => {
    const v = (at: number) => ({ at, text: `v${at}` });
    expect(JSON.parse(merge('doc.a.versions', j([v(3), v(1)]), j([v(2), v(1)])).value)).toEqual([v(3), v(2), v(1)]);
  });
  it('el diccionario y las referencias se suman; del título gana el último', () => {
    expect(JSON.parse(merge('dictionary', j(['b']), j(['a', 'b'])).value)).toEqual(['a', 'b']);
    const ref = (id: number) => ({ id, label: `L ${id}`, reference: `R${id}` });
    expect(JSON.parse(merge('doc.a.references', j([ref(1)]), j([ref(2)])).value)).toHaveLength(2);
    expect(merge('doc.a.meta', j({ title: 'viejo', updated: 1 }), j({ title: 'nuevo', updated: 2 })).value).toContain('nuevo');
  });
});

it('la huella cambia con una letra y distingue vacío de ausente', () => {
  expect(hash('hola')).not.toBe(hash('hole'));
  expect(hash('')).not.toBe(hash(null));
});
