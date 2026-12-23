import { describe, expect, it } from 'vitest';
import { citationEdit, isCited, locate } from './research';

const S = 'Frente a behavior cloning, sube la tasa de éxito.';
const TEXT = `La tesis va aquí. ${S} Otra frase.`;
const CITE = '(Chi et al., 2023)';

function apply(text: string, e: { from: number; to: number; insert: string }) {
  return text.slice(0, e.from) + e.insert + text.slice(e.to);
}

describe('fuentes de un texto', () => {
  it('encuentra la frase en su sitio o, si el texto se movió, la más cercana', () => {
    const at = TEXT.indexOf(S);
    expect(locate(TEXT, S, at)).toEqual({ from: at, to: at + S.length });
    const moved = `Nuevo comienzo. ${TEXT}`;
    expect(locate(moved, S, at)).toEqual({ from: moved.indexOf(S), to: moved.indexOf(S) + S.length });
    expect(locate(TEXT, 'Una frase que no está.', 0)).toBeNull();
  });

  it('pone la cita antes del punto final, una sola vez, y la sigue encontrando después', () => {
    const at = locate(TEXT, S, TEXT.indexOf(S))!;
    const cited = apply(TEXT, citationEdit(TEXT, at, CITE)!);
    expect(cited).toBe(`La tesis va aquí. Frente a behavior cloning, sube la tasa de éxito ${CITE}. Otra frase.`);
    const again = locate(cited, S, at.from)!;
    expect(isCited(cited, again, CITE)).toBe(true);
    expect(citationEdit(cited, again, CITE)).toBeNull();
  });

  it('con comillas de cierre o sin punto final', () => {
    const quoted = '«Funciona en robots reales.»';
    expect(apply(quoted, citationEdit(quoted, { from: 0, to: quoted.length }, CITE)!)).toBe(`«Funciona en robots reales ${CITE}.»`);
    const bare = 'Sin punto final';
    expect(apply(bare, citationEdit(bare, { from: 0, to: bare.length }, CITE)!)).toBe(`Sin punto final ${CITE}`);
  });
});
