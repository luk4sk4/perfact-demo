import { defaultKeymap, history, historyKeymap, undo } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { openSearchPanel, search, searchKeymap } from '@codemirror/search';
import { EditorState, RangeSetBuilder, StateEffect, StateField, Transaction, type ChangeDesc } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, keymap, placeholder } from '@codemirror/view';
import { autoUpdate, flip, offset, shift, useFloating } from '@floating-ui/react';
import { tags } from '@lezer/highlight';
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, type ReactNode, type Ref } from 'react';
import type { Issue } from '../../../shared/types';
import { type Edit, link, toggleInline, toggleLines } from './format';
import type { ClaimMark } from './research';

export type Format = 'bold' | 'italic' | 'heading' | 'subheading' | 'list' | 'numbered' | 'quote' | 'link';
const FORMATS: Record<Format, (text: string, from: number, to: number) => Edit> = {
  bold: (t, a, b) => toggleInline(t, a, b, '**'),
  italic: (t, a, b) => toggleInline(t, a, b, '*'),
  heading: (t, a, b) => toggleLines(t, a, b, '## '),
  subheading: (t, a, b) => toggleLines(t, a, b, '### '),
  list: (t, a, b) => toggleLines(t, a, b, '- '),
  numbered: (t, a, b) => toggleLines(t, a, b, '1. '),
  quote: (t, a, b) => toggleLines(t, a, b, '> '),
  link,
};

function applyFormat(view: EditorView, format: Format) {
  const { from, to } = view.state.selection.main;
  const e = FORMATS[format](view.state.doc.toString(), from, to);
  view.dispatch({ changes: { from: e.from, to: e.to, insert: e.insert }, selection: { anchor: e.select.from, head: e.select.to }, userEvent: 'input.format', scrollIntoView: true });
  view.focus();
  return true;
}

export interface EditorHandle {
  /** Sustituye un tramo. Es un único paso de deshacer (Ctrl+Z). */
  replace: (from: number, to: number, insert: string) => void;
  /** Varias sustituciones (offsets del texto actual) en un único paso de deshacer. */
  replaceMany: (edits: { from: number; to: number; insert: string }[]) => void;
  setText: (text: string) => void;
  selection: () => { from: number; to: number };
  select: (from: number, to: number) => void;
  focus: () => void;
  undo: () => void;
  format: (format: Format) => void;
  /** Escribe en el cursor (o en lugar de la selección). */
  insert: (text: string) => void;
  openSearch: () => void;
  /** Pone el texto que llega de otra pestaña cambiando solo lo distinto: el cursor y el deshacer siguen en su sitio. */
  sync: (text: string) => void;
  /** Lleva la vista a una posición del texto. */
  reveal: (pos: number) => void;
}

interface Props {
  ref: Ref<EditorHandle>;
  initialText: string;
  issues: Issue[];
  activeId: string | null;
  /** Contenido de la tarjeta flotante (o null si no hay ninguna abierta). */
  popover: ReactNode;
  /** Tramo del texto junto al que se coloca la tarjeta flotante. */
  anchor: { from: number; to: number } | null;
  onChange: (text: string, changes: ChangeDesc) => void;
  /** `typed` = el cambio de cursor viene de teclear (no de mover el cursor ni de pegar). */
  onSelection: (from: number, to: number, typed: boolean) => void;
  /** El cursor entra en una sugerencia (o sale: null). `open` = abrir la tarjeta. */
  onPick: (id: string | null, open: boolean) => void;
  onStep: (dir: 1 | -1) => void;
  onAccept: () => void;
  /** F9: ir a la afirmación siguiente (o anterior) y abrir su ficha. */
  onClaimStep: (dir: 1 | -1) => void;
  /** Afirmaciones con fuente buscada: se tiñen según su estado. */
  claims: ClaimMark[];
  /** Clic en una afirmación (fuera de una sugerencia); sin él, el clic solo pone el cursor. */
  onClaim?: (id: string) => void;
}

// El Markdown se ve como lo que es (título, negrita, cursiva) sin dejar de ser texto: sus signos, en gris.
const look = HighlightStyle.define([
  { tag: tags.heading1, fontSize: '1.5em', fontWeight: '650', lineHeight: '1.35' },
  { tag: tags.heading2, fontSize: '1.26em', fontWeight: '650', lineHeight: '1.4' },
  { tag: [tags.heading3, tags.heading4, tags.heading5, tags.heading6], fontSize: '1.08em', fontWeight: '650' },
  { tag: tags.strong, fontWeight: '680' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.quote, color: 'var(--ink-2)' },
  { tag: tags.url, color: 'var(--ink-3)' },
  { tag: tags.processingInstruction, color: 'var(--ink-3)', fontWeight: '400' },
]);

const PHRASES = {
  Find: 'Buscar', Replace: 'Reemplazar por', next: 'Siguiente', previous: 'Anterior', all: 'Seleccionar todas',
  'match case': 'Mayúsculas', 'by word': 'Palabra entera', regexp: 'Expresión regular', replace: 'Reemplazar',
  'replace all': 'Reemplazar todas', close: 'Cerrar', 'current match': 'coincidencia actual',
  'replaced $ matches': '$ cambios hechos', 'replaced match on line $': 'cambiado en la línea $', 'on line': 'en la línea',
};

const setMarks = StateEffect.define<{ issues: Issue[]; activeId: string | null }>();

/**
 * Los subrayados son decoraciones de CodeMirror. Entre una revisión y la siguiente se
 * recolocan solas con cada edición (`map`), así que nunca quedan debajo de otra palabra.
 */
const marksField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) if (e.is(setMarks)) deco = buildMarks(e.value.issues, e.value.activeId, tr.state.doc.length);
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

function buildMarks(issues: Issue[], activeId: string | null, docLength: number): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  let pos = 0;
  // `issues` llega ordenado por posición y sin solapes (lo garantiza el servidor y App).
  for (const it of issues) {
    const end = it.offset + it.length;
    if (it.offset < pos || end > docLength || it.length === 0) continue;
    builder.add(
      it.offset,
      end,
      Decoration.mark({ class: `mark mark-${it.category}${it.id === activeId ? ' is-active' : ''}` }),
    );
    pos = end;
  }
  return builder.finish();
}

const setClaims = StateEffect.define<ClaimMark[]>();

/** Las afirmaciones van en su propio campo: se solapan con los subrayados sin estorbarse. */
const claimsField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects)
      if (e.is(setClaims)) {
        const len = tr.state.doc.length;
        deco = Decoration.set(
          e.value
            .filter((c) => c.from < c.to && c.to <= len)
            .map((c) => Decoration.mark({ class: `claim-mark is-${c.status}`, attributes: { 'data-claim': c.id } }).range(c.from, c.to)),
          true,
        );
      }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const isMobile = () => window.matchMedia('(max-width: 1023px)').matches;

/**
 * Editor de texto plano sobre CodeMirror 6: solo pinta la parte visible del documento
 * (va fluido con decenas de miles de palabras), tiene su propio historial de deshacer
 * y funciona con teclados móviles e IME.
 */
export function Editor(props: Props) {
  const { ref, issues, activeId, popover, anchor } = props;
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  // Los manejadores de CodeMirror se crean una vez: leen siempre lo último de aquí.
  const live = useRef(props);
  live.current = props;

  useLayoutEffect(() => {
    const issueAt = (pos: number) => live.current.issues.find((i) => pos >= i.offset && pos <= i.offset + i.length);
    const view = new EditorView({
      parent: hostRef.current!,
      state: EditorState.create({
        doc: live.current.initialText,
        extensions: [
          history(),
          marksField,
          claimsField,
          EditorView.lineWrapping,
          markdown(),
          syntaxHighlighting(look),
          search({ top: true }),
          EditorState.phrases.of(PHRASES),
          placeholder('Escribe o pega aquí tu texto, en español o en inglés…'),
          EditorView.contentAttributes.of({
            spellcheck: 'false',
            autocorrect: 'off',
            autocapitalize: 'sentences',
            'aria-label': 'Texto a revisar',
            'aria-multiline': 'true',
          }),
          // La barra superior es fija: que no tape la línea a la que saltamos.
          EditorView.scrollMargins.of(() => ({ top: 88, bottom: isMobile() ? 120 : 40 })),
          keymap.of([
            { key: 'F8', run: () => (live.current.onStep(1), true), shift: () => (live.current.onStep(-1), true) },
            { key: 'F9', run: () => (live.current.onClaimStep(1), true), shift: () => (live.current.onClaimStep(-1), true) },
            { key: 'Mod-b', run: (v) => applyFormat(v, 'bold') },
            { key: 'Mod-i', run: (v) => applyFormat(v, 'italic') },
            { key: 'Mod-k', run: (v) => applyFormat(v, 'link') },
            // Con Ctrl+Alt no: en un teclado español es AltGr y escribe «|» y «@».
            { key: 'Mod-Shift-1', run: (v) => applyFormat(v, 'heading') },
            { key: 'Mod-Shift-2', run: (v) => applyFormat(v, 'subheading') },
            { key: 'Mod-Shift-7', run: (v) => applyFormat(v, 'numbered') },
            { key: 'Mod-Shift-8', run: (v) => applyFormat(v, 'list') },
            ...searchKeymap,
            { key: 'Mod-Enter', run: () => (live.current.onAccept(), true) },
            { key: 'Escape', run: () => (live.current.onPick(null, false), true) },
            ...defaultKeymap,
            ...historyKeymap,
          ]),
          EditorView.domEventHandlers({
            click(event, v) {
              if (!v.state.selection.main.empty) return;
              const pos = v.posAtCoords({ x: event.clientX, y: event.clientY });
              const hit = pos === null ? undefined : issueAt(pos);
              live.current.onPick(hit?.id ?? null, !!hit);
              const claim = !hit && pos !== null ? live.current.claims.find((c) => pos >= c.from && pos <= c.to) : undefined;
              if (claim) live.current.onClaim?.(claim.id);
            },
          }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) live.current.onChange(u.state.doc.toString(), u.changes);
            if (u.selectionSet || u.docChanged) {
              const sel = u.state.selection.main;
              live.current.onSelection(sel.from, sel.to, u.transactions.some((t) => t.isUserEvent('input.type')));
              // Al moverse con el teclado, la tarjeta del panel sigue al cursor.
              if (!u.docChanged && sel.empty && u.transactions.some((t) => t.isUserEvent('select') && !t.isUserEvent('select.pointer')))
                live.current.onPick(issueAt(sel.head)?.id ?? null, false);
            }
          }),
        ],
      }),
    });
    viewRef.current = view;
    return () => view.destroy();
  }, []);

  useImperativeHandle(ref, () => {
    const view = () => viewRef.current!;
    return {
      replace(from, to, insert) {
        view().dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: 'input.correct' });
      },
      replaceMany(edits) {
        if (edits.length) view().dispatch({ changes: edits, userEvent: 'input.correct' });
      },
      setText(text) {
        view().dispatch({ changes: { from: 0, to: view().state.doc.length, insert: text }, selection: { anchor: 0 } });
      },
      selection() {
        const s = view().state.selection.main;
        return { from: s.from, to: s.to };
      },
      select(from, to) {
        view().dispatch({ selection: { anchor: from, head: to } });
      },
      format: (format) => void applyFormat(view(), format),
      insert(text) {
        view().dispatch({ ...view().state.replaceSelection(text), userEvent: 'input.correct', scrollIntoView: true });
      },
      openSearch: () => void openSearchPanel(view()),
      sync(text) {
        const now = view().state.doc.toString();
        let a = 0;
        while (a < now.length && a < text.length && now[a] === text[a]) a++;
        let b = 0;
        while (b < now.length - a && b < text.length - a && now[now.length - 1 - b] === text[text.length - 1 - b]) b++;
        if (now !== text)
          view().dispatch({
            changes: { from: a, to: now.length - b, insert: text.slice(a, text.length - b) },
            annotations: Transaction.addToHistory.of(false),
          });
      },
      focus: () => view().focus(),
      undo: () => void undo(view()),
      reveal(pos) {
        const len = view().state.doc.length;
        view().dispatch({ effects: EditorView.scrollIntoView(Math.min(pos, len), { y: 'center' }) });
      },
    };
  }, []);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: setMarks.of({ issues, activeId }) });
  }, [issues, activeId]);

  const { claims } = props;
  useEffect(() => {
    viewRef.current?.dispatch({ effects: setClaims.of(claims) });
  }, [claims]);

  // Tarjeta flotante anclada al tramo del texto (Floating UI la mantiene dentro de la
  // pantalla y la voltea hacia arriba si no cabe debajo).
  const open = !!popover && !!anchor;
  const { refs, floatingStyles, isPositioned } = useFloating({
    open,
    strategy: 'fixed',
    placement: 'bottom-start',
    middleware: [offset(10), flip({ padding: { top: 72, bottom: 8 } }), shift({ padding: 8 })],
    whileElementsMounted: autoUpdate,
  });
  const from = anchor?.from ?? -1;
  const to = anchor?.to ?? -1;
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!open || !view) return refs.setPositionReference(null);
    refs.setPositionReference({
      contextElement: view.dom,
      getBoundingClientRect() {
        const len = view.state.doc.length;
        const a = view.coordsAtPos(Math.min(from, len), 1);
        const b = view.coordsAtPos(Math.min(to, len), -1);
        if (!a) return view.dom.getBoundingClientRect();
        // Si el tramo ocupa varias líneas, nos anclamos a la última.
        const sameLine = b && Math.abs(b.top - a.top) < 4;
        const left = sameLine || !b ? a.left : view.contentDOM.getBoundingClientRect().left;
        const right = b ? b.right : a.right;
        const top = b ? Math.min(a.top, b.top) : a.top;
        const bottom = b ? b.bottom : a.bottom;
        return new DOMRect(left, top, Math.max(1, right - left), bottom - top);
      },
    });
  }, [open, from, to, refs]);

  return (
    <div className="editor">
      <div className="editor-host" ref={hostRef} />
      {open && (
        <div
          ref={refs.setFloating}
          className="popover"
          style={{ ...floatingStyles, visibility: isPositioned ? 'visible' : 'hidden' }}
          role="dialog"
          aria-label="Sugerencia"
          // Los clics en la tarjeta no le quitan el foco ni la selección al editor.
          onMouseDown={(e) => {
            if (!(e.target as HTMLElement).closest('input, textarea')) e.preventDefault();
          }}
        >
          {/* La animación va en un hijo: el transform del padre es la posición. */}
          <div className="popover-body">{popover}</div>
        </div>
      )}
    </div>
  );
}
