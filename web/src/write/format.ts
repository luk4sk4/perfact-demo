// Formato Markdown sobre un tramo de texto: puro, para poder probarlo sin editor.
export interface Edit {
  from: number;
  to: number;
  insert: string;
  /** Qué queda seleccionado después. */
  select: { from: number; to: number };
}

/** Pone o quita `mark` («**», «*») alrededor de la selección. */
export function toggleInline(text: string, from: number, to: number, mark: string): Edit {
  while (from < to && /\s/.test(text[from]!)) from++;
  while (to > from && /\s/.test(text[to - 1]!)) to--;
  const n = mark.length;
  const sel = text.slice(from, to);
  // «*» no puede confundirse con la mitad de un «**».
  const bare = (i: number) => mark !== '*' || text[i] !== '*' || text[i - 1] === '*' || text[i + 1] !== '*';
  const alone = (s: string) => mark !== '*' || !s.startsWith('**') || s.startsWith('***');
  if (sel.length >= 2 * n && sel.startsWith(mark) && sel.endsWith(mark) && alone(sel)) {
    const insert = sel.slice(n, -n);
    return { from, to, insert, select: { from, to: from + insert.length } };
  }
  const outer = text.slice(from - n, from) === mark && text.slice(to, to + n) === mark;
  const half = mark === '*' && text.slice(from - 2, from) === '**' && text.slice(from - 3, from) !== '***';
  if (outer && !half && bare(from - n)) return { from: from - n, to: to + n, insert: sel, select: { from: from - n, to: to - n } };
  return { from, to, insert: mark + sel + mark, select: { from: from + n, to: to + n } };
}

const PREFIX = /^(?:#{1,6} |> |[-*+] |\d+[.)] )/;

/** Pone `prefix` («## », «- », «1. », «> ») en las líneas de la selección, o lo quita si ya lo llevan todas. */
export function toggleLines(text: string, from: number, to: number, prefix: string): Edit {
  const start = text.lastIndexOf('\n', from - 1) + 1;
  const nl = text.indexOf('\n', Math.max(from, to));
  const end = nl < 0 ? text.length : nl;
  const lines = text.slice(start, end).split('\n');
  const numbered = prefix === '1. ';
  const has = (l: string) => (numbered ? /^\d+[.)] /.test(l) : l.startsWith(prefix));
  const full = lines.filter((l) => l.trim());
  const off = full.length > 0 && full.every(has);
  let n = 0;
  const insert = lines
    .map((l) => (!l.trim() && lines.length > 1 ? l : (off ? '' : numbered ? `${++n}. ` : prefix) + l.replace(PREFIX, '')))
    .join('\n');
  const caret = start + insert.length;
  return { from: start, to: end, insert, select: from === to ? { from: caret, to: caret } : { from: start, to: caret } };
}

/** Enlace: con una dirección seleccionada va dentro del paréntesis; con texto, se queda por escribir la dirección. */
export function link(text: string, from: number, to: number): Edit {
  const sel = text.slice(from, to);
  if (/^https?:\/\/\S+$/.test(sel)) return { from, to, insert: `[](${sel})`, select: { from: from + 1, to: from + 1 } };
  const at = from + sel.length + 3;
  return { from, to, insert: `[${sel}](https://)`, select: { from: at, to: at + 8 } };
}
