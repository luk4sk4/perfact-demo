// Operaciones del cliente sobre la lista de sugerencias.

import type { ChangeDesc } from '@codemirror/state';
import type { Issue } from '../../../shared/types';

const isWordChar = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);

/**
 * Recoloca las sugerencias tras una edición del editor. Las que quedan antes o después
 * de lo editado se conservan (desplazadas); las que tocan la zona editada se descartan,
 * porque ya no describen el texto: la siguiente revisión dirá lo que toque. Así los
 * subrayados no "bailan" ni señalan la palabra equivocada mientras llega la revisión.
 *
 * `after` es el texto ya editado: hace falta para distinguir "teh" → "tehx" (la palabra
 * cambia, se descarta) de "teh" → "teh," (la palabra sigue igual, se conserva).
 */
export function mapIssues(issues: Issue[], changes: ChangeDesc, after: string): Issue[] {
  if (changes.empty) return issues;
  const out: Issue[] = [];
  for (const it of issues) {
    const from = it.offset;
    const to = it.offset + it.length;
    let keep = true;
    changes.iterChangedRanges((fromA, toA, fromB, toB) => {
      if (!keep || toA < from || fromA > to) return; // no la toca
      if (toA === from && fromA !== to) keep = !isWordChar(after[toB - 1]); // pegada por delante
      else if (fromA === to && toA !== from) keep = !isWordChar(after[fromB]); // pegada por detrás
      else keep = false;
    });
    if (!keep) continue;
    const offset = changes.mapPos(from, 1);
    const end = changes.mapPos(to, -1);
    if (end <= offset) continue;
    out.push(offset === from && end === to ? it : { ...it, offset, length: end - offset });
  }
  return out;
}

/** Clave estable de "esta regla sobre esta palabra", para recordar lo que se ignora. */
export function issueKey(i: Issue, text: string) {
  return `${i.ruleId}|${text.slice(i.offset, i.offset + i.length)}`;
}
