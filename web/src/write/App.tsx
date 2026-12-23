import { Tabs } from '@base-ui/react/tabs';
import type { ChangeDesc } from '@codemirror/state';
import { Bold, BookMarked, Check, ChevronDown, Copy, Download, Eraser, FilePlus2, FolderOpen, Heading2, History, Italic, Link2, List, ListOrdered, Maximize2, Minimize2, MoreHorizontal, Printer, Quote, Search, Trash2 } from 'lucide-react';
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { countWords, mergeIssues, scoreText, sentenceAround } from '../../../shared/text';
import type { Category, EnVariant, Issue, Lang, LangMode, Tone } from '../../../shared/types';
import { Dialog, Menu, Tip } from '../components/ui';
import { CitePicker } from './CitePicker';
import { freeSpace, CURRENT, DOCS, docKey, docName, fileFor, loadDocs, newDoc, pushVersion, removeDoc, validDocs, validRefs, validVersions, type DocMeta, type Version } from './docs';
import { Editor, type EditorHandle, type Format } from './Editor';
import { IssueCard } from './IssueCard';
import { issueKey, mapIssues } from './issues';
import { PrintArticle } from './PrintArticle';
import { addRefs, assemble, spaced, type CiteStyle } from './refs';
import { CATEGORIES, downloadBlob, downloadText, useCheck, useDeepCheck, useHealth, useIsMobile, usePersistent, type CheckStatus } from './lib';
import { Synonyms } from './Synonyms';
import { Rewrite, type RewriteCommand, type Target } from './Rewrite';
import type { ClaimMark, Ref } from './research';
import { Sources } from './Sources';
import { onSyncStatus, syncStatus } from './sync';
import { Versions } from './Versions';
import './styles.css';

export { firstSync } from './sync';

// Un artículo corto con lo que PERFACT sabe hacer: erratas para Sugerencias y afirmaciones y una cifra para Fuentes.
const SAMPLE = `## ¿Subir el salario mínimo destruye empleo?

El salario minimo es una de las medidas mas discutidas de la política económica. Sus críticos dicen que encarece la contratación y sus defensores, que reduce la desigualdad. Haber qué dicen los datos.

En España, la tasa de paro juvenil sigue por encima del 20 %. Sin embargo, buena parte de los estudios recientes no encuentra que las subidas moderadas del salario mínimo reduzcan el empleo de forma apreciable. Además, el salario mínimo comprime la desigualdad salarial en la parte baja de la distribución.

En resumen, subir el salario mínimo de forma gradual mejora los sueldos más bajos sin un coste claro en empleo.`;

const PAGE = 60; // tarjetas que se pintan de una vez en la lista
const MAX_DEEP_CHARS = 60_000;

interface Toast {
  id: number;
  msg: string;
  undo?: boolean;
}

const TOOLS: { format: Format; label: string; keys?: string; icon: typeof Bold }[] = [
  { format: 'heading', label: 'Título de apartado', keys: 'Ctrl+Mayús+1', icon: Heading2 },
  { format: 'bold', label: 'Negrita', keys: 'Ctrl+B', icon: Bold },
  { format: 'italic', label: 'Cursiva', keys: 'Ctrl+I', icon: Italic },
  { format: 'list', label: 'Lista', keys: 'Ctrl+Mayús+8', icon: List },
  { format: 'numbered', label: 'Lista numerada', keys: 'Ctrl+Mayús+7', icon: ListOrdered },
  { format: 'quote', label: 'Cita larga', icon: Quote },
  { format: 'link', label: 'Enlace', keys: 'Ctrl+K', icon: Link2 },
];

/** Los textos y cuál está abierto. Cada uno se monta aparte (`key`), así que nada de uno se cuela en otro. */
export function App() {
  const [first] = useState(loadDocs);
  const [docs, setDocs] = usePersistent<DocMeta[]>(DOCS, first.docs, { valid: validDocs });
  const [current, setCurrent] = useState(first.current);
  const doc = docs.find((d) => d.id === current) ?? docs[0]!;
  // Sin sincronizar entre pestañas a propósito: cada una puede tener un texto distinto.
  useEffect(() => localStorage.setItem(CURRENT, JSON.stringify(doc.id)), [doc.id]);

  // Las piezas de un texto se borran cuando su editor ya se ha cerrado: al cerrarse guarda lo pendiente.
  const removed = useRef<string | null>(null);
  useEffect(() => {
    if (removed.current) removeDoc(removed.current);
    removed.current = null;
  }, [docs]);

  const patch = useCallback((change: Partial<DocMeta>) => setDocs((ds) => ds.map((d) => (d.id === doc.id ? { ...d, ...change } : d))), [doc.id, setDocs]);
  const add = (title = '', text = '') => {
    const d = newDoc(title);
    if (text) localStorage.setItem(docKey(d.id, 'text'), JSON.stringify(text));
    setDocs((ds) => [d, ...ds]);
    setCurrent(d.id);
  };
  const remove = () => {
    removed.current = doc.id;
    const rest = docs.filter((d) => d.id !== doc.id);
    const next = rest.length ? rest : [newDoc()];
    setDocs(next);
    setCurrent([...next].sort((a, b) => b.updated - a.updated)[0]!.id);
  };
  return <Article key={doc.id} doc={doc} docs={docs} onPatch={patch} onOpen={setCurrent} onAdd={add} onRemove={remove} />;
}

interface ArticleProps {
  doc: DocMeta;
  docs: DocMeta[];
  onPatch: (change: Partial<DocMeta>) => void;
  onOpen: (id: string) => void;
  onAdd: (title?: string, text?: string) => void;
  onRemove: () => void;
}

function Article({ doc, docs, onPatch, onOpen, onAdd, onRemove }: ArticleProps) {
  const editorRef = useRef<EditorHandle>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const [text, setText, textSaved] = usePersistent(docKey(doc.id, 'text'), '', {
    onRemote: (t) => {
      wasSaved.current = t; // ya lo apuntó en la lista la pestaña que lo escribió: repetirlo desde aquí la pisaría
      editorRef.current?.sync(t);
    },
    onFull: freeSpace,
  });
  const wasSaved = useRef(text);
  const [refs, setRefs] = usePersistent<Ref[]>(docKey(doc.id, 'references'), [], { valid: validRefs });
  const [versions, setVersions] = usePersistent<Version[]>(docKey(doc.id, 'versions'), [], { valid: validVersions });
  const [citeStyle, setCiteStyle] = usePersistent<CiteStyle>('perfact.citeStyle', 'apa');
  const [mode, setMode] = usePersistent<LangMode>('perfact.mode', 'auto');
  const [enVariant, setEnVariant] = usePersistent<EnVariant>('perfact.enVariant', 'en-US');
  const [picky, setPicky] = usePersistent('perfact.picky', false);
  const [dictionary, setDictionary] = usePersistent<string[]>('perfact.dictionary', []);
  const [dismissed, setDismissed] = usePersistent<string[]>('perfact.dismissed', []);
  const [disabledRules, setDisabledRules] = usePersistent<{ id: string; title: string }[]>('perfact.disabledRules', []);

  const [tab, setTab] = useState<'issues' | 'rewrite' | 'sources'>('issues');
  const [dialog, setDialog] = useState<'versions' | 'cite' | 'remove' | null>(null);
  const [printing, setPrinting] = useState<string | null>(null);
  const [calm, setCalm] = useState(false);
  const [filter, setFilter] = useState<Category | 'all'>('all');
  const [limit, setLimit] = useState(PAGE);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [sel, setSel] = useState({ from: 0, to: 0 });
  /** Posición del cursor mientras se teclea: la palabra a medio escribir no se subraya. */
  const [typingAt, setTypingAt] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [claimMarks, setClaimMarks] = useState<ClaimMark[]>([]);
  const [claimFocus, setClaimFocus] = useState<{ id: string; n: number } | null>(null);
  // Con Fuentes abierta, pulsar una frase marcada lleva a su ficha. No cambia de pestaña ni abre
  // la hoja: casi todo el texto puede estar marcado y hay que poder poner el cursor sin saltos.
  const openClaim = useCallback((id: string) => setClaimFocus({ id, n: Date.now() }), []);
  const [toast, setToast] = useState<Toast | null>(null);
  const [command, setCommand] = useState<RewriteCommand | null>(null);
  const [aiIssues, setAiIssues] = useState<Issue[]>([]);

  const initialText = useRef(text).current;
  const textRef = useRef(text);
  textRef.current = text;
  const isMobile = useIsMobile();
  const health = useHealth();

  const { issues, setIssues, segments, status, error, progress, retry } = useCheck(text, { mode, enVariant, picky });

  // ---------- revisión a fondo con IA ----------
  // Si el texto cambia mientras la IA lee, sus hallazgos se recolocan con estos cambios.
  const sinceDeepStart = useRef<ChangeDesc | null>(null);
  const deep = useDeepCheck((found) => {
    const changes = sinceDeepStart.current;
    const placed = changes ? mapIssues(found, changes, textRef.current) : found;
    setAiIssues((prev) => [...prev.filter((p) => !placed.some((n) => n.offset < p.offset + p.length && p.offset < n.offset + n.length)), ...placed]);
  });

  function startDeepCheck() {
    const whole = sel.from === sel.to;
    const from = whole ? 0 : sel.from;
    const to = whole ? text.length : sel.to;
    sinceDeepStart.current = null;
    setAiIssues((prev) => prev.filter((i) => i.offset + i.length <= from || i.offset >= to));
    void deep.start(text.slice(from, to), from, mode);
  }

  // ---------- qué se enseña ----------
  const visible = useMemo(() => {
    const dict = new Set(dictionary.map((w) => w.toLowerCase()));
    const dis = new Set(dismissed);
    const off = new Set(disabledRules.map((r) => r.id));
    return mergeIssues(
      [...issues, ...aiIssues].filter((i) => {
        const word = text.slice(i.offset, i.offset + i.length);
        if (off.has(i.ruleId) || dis.has(`${i.ruleId}|${word}`)) return false;
        if (i.issueType === 'misspelling' && dict.has(word.toLowerCase())) return false;
        if (typingAt !== null && i.offset + i.length === typingAt) return false;
        return true;
      }),
    );
  }, [issues, aiIssues, dictionary, dismissed, disabledRules, text, typingAt]);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;

  const deferredText = useDeferredValue(text);
  const words = useMemo(() => countWords(deferredText), [deferredText]);
  const score = scoreText(words, visible);
  const counts = useMemo(() => {
    const c: Record<Category, number> = { correctness: 0, clarity: 0, engagement: 0, delivery: 0 };
    for (const i of visible) c[i.category]++;
    return c;
  }, [visible]);
  const listed = useMemo(() => (filter === 'all' ? visible : visible.filter((i) => i.category === filter)), [visible, filter]);
  const active = useMemo(() => visible.find((i) => i.id === activeId) ?? null, [visible, activeId]);
  const activeIndex = active ? listed.indexOf(active) : -1;
  const shown = listed.slice(0, Math.max(limit, activeIndex + 1));
  // Solo las correcciones de reglas con una única propuesta: son las que no admiten duda.
  const clearFixes = useMemo(
    () => visible.filter((i) => i.source === 'lt' && i.category === 'correctness' && i.replacements.length === 1),
    [visible],
  );

  // Cada revisión trae identificadores nuevos: si la sugerencia abierta sigue ahí
  // (misma regla, mismo sitio), se mantiene abierta en vez de cerrarse sola.
  const lastActive = useRef<Issue | null>(null);
  if (active) lastActive.current = active;
  useEffect(() => {
    if (!activeId || active) return;
    const prev = lastActive.current;
    const same = prev && visible.find((i) => i.ruleId === prev.ruleId && i.offset === prev.offset && i.length === prev.length);
    if (same) setActiveId(same.id);
    else {
      setActiveId(null);
      setPopoverOpen(false);
    }
  }, [activeId, active, visible]);

  // ---------- acciones ----------
  const notify = useCallback((msg: string, undo = false) => setToast({ id: Date.now(), msg, undo }), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.undo ? 7000 : 3000);
    return () => clearTimeout(t);
  }, [toast]);

  const handleChange = useCallback(
    (next: string, changes: ChangeDesc) => {
      setIssues((prev) => mapIssues(prev, changes, next));
      setAiIssues((prev) => mapIssues(prev, changes, next));
      sinceDeepStart.current = sinceDeepStart.current ? sinceDeepStart.current.composeDesc(changes) : changes;
      textRef.current = next;
      setText(next);
    },
    [setIssues, setText],
  );

  const handleSelection = useCallback((from: number, to: number, typed: boolean) => {
    setSel((s) => (s.from === from && s.to === to ? s : { from, to }));
    setTypingAt(typed && from === to ? to : null);
  }, []);

  const pick = useCallback((id: string | null, open: boolean) => {
    setHoverId(null); // al expandirse, la tarjeta ya no avisa de que el ratón sale
    setActiveId(id);
    setPopoverOpen(open);
    if (id && window.matchMedia('(min-width: 1024px)').matches)
      document.getElementById(`card-${id}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, []);

  /** Abre la sugerencia siguiente (o anterior) a la activa o, si no hay, al cursor. */
  const step = useCallback((dir: 1 | -1, fromOffset?: number) => {
    const list = visibleRef.current;
    const ed = editorRef.current;
    if (!list.length || !ed) return;
    const cur = fromOffset === undefined && activeIdRef.current ? list.findIndex((i) => i.id === activeIdRef.current) : -1;
    let idx: number;
    if (cur >= 0) idx = (cur + dir + list.length) % list.length;
    else {
      const caret = fromOffset ?? ed.selection().from;
      idx = dir === 1 ? list.findIndex((i) => i.offset >= caret) : list.findLastIndex((i) => i.offset + i.length <= caret);
      if (idx < 0) idx = dir === 1 ? 0 : list.length - 1;
    }
    const next = list[idx]!;
    ed.select(next.offset, next.offset);
    ed.reveal(next.offset);
    setSheetOpen(false);
    pick(next.id, true);
  }, [pick]);

  /** Aplica una corrección. `then` decide qué pasa después: nada, o saltar a la siguiente. */
  const applyFix = useCallback(
    (issue: Issue, value: string, then: 'close' | 'next-card' | 'next-popover') => {
      const ed = editorRef.current;
      if (!ed) return;
      ed.replace(issue.offset, issue.offset + issue.length, value);
      setActiveId(null);
      setPopoverOpen(false);
      if (then === 'close') return;
      // La lista aún tiene las posiciones de antes del cambio: la siguiente se busca ahí y
      // se desplaza lo que haya crecido o encogido el texto. Sin esperar a un fotograma:
      // requestAnimationFrame no corre con la pestaña en segundo plano.
      const next = visibleRef.current.find((i) => i.offset >= issue.offset + issue.length);
      if (!next) return;
      const at = next.offset + value.length - issue.length;
      if (then === 'next-popover') {
        ed.select(at, at);
        setSheetOpen(false);
        pick(next.id, true);
      } else setActiveId(next.id);
      ed.reveal(at);
    },
    [pick],
  );
  const applyFromPopover = useCallback((i: Issue, v: string) => applyFix(i, v, 'close'), [applyFix]);
  const applyFromList = useCallback((i: Issue, v: string) => applyFix(i, v, 'next-card'), [applyFix]);
  const acceptActive = useCallback(() => {
    const cur = visibleRef.current.find((i) => i.id === activeIdRef.current);
    if (cur?.replacements[0] !== undefined) applyFix(cur, cur.replacements[0], 'next-popover');
  }, [applyFix]);

  const dismiss = useCallback(
    (issue: Issue) => {
      setDismissed((d) => [...d, issueKey(issue, textRef.current)].slice(-1000));
      setActiveId(null);
      setPopoverOpen(false);
    },
    [setDismissed],
  );

  const addWord = useCallback(
    (issue: Issue) => {
      const w = textRef.current.slice(issue.offset, issue.offset + issue.length);
      setDictionary((d) => (d.some((x) => x.toLowerCase() === w.toLowerCase()) ? d : [...d, w]));
      setActiveId(null);
      setPopoverOpen(false);
      notify(`«${w}» está en tu diccionario.`);
    },
    [setDictionary, notify],
  );

  const disableRule = useCallback(
    (issue: Issue) => {
      setDisabledRules((r) => (r.some((x) => x.id === issue.ruleId) ? r : [...r, { id: issue.ruleId, title: issue.title }]));
      setActiveId(null);
      setPopoverOpen(false);
      notify('Regla desactivada. Puedes reactivarla en Ajustes.');
    },
    [setDisabledRules, notify],
  );

  function acceptAll() {
    const ed = editorRef.current;
    if (!ed || clearFixes.length === 0) return;
    ed.replaceMany(clearFixes.map((i) => ({ from: i.offset, to: i.offset + i.length, insert: i.replacements[0]! })));
    notify(`${clearFixes.length} correcciones aplicadas.`, true);
  }

  const selectFromList = useCallback(
    (issue: Issue) => {
      const ed = editorRef.current;
      if (!ed) return;
      ed.select(issue.offset, issue.offset);
      ed.reveal(issue.offset);
      // En móvil la lista tapa el texto: se cierra y la sugerencia se abre sobre él.
      if (window.matchMedia('(max-width: 1023px)').matches) {
        setSheetOpen(false);
        pick(issue.id, true);
      } else pick(issue.id, false);
    },
    [pick],
  );

  const getTarget = useCallback((): Target => {
    const t = textRef.current;
    let { from, to } = editorRef.current!.selection();
    if (from === to) {
      from = 0;
      to = t.length;
    }
    return { from, to, original: t.slice(from, to), before: t.slice(Math.max(0, from - 1500), from), after: t.slice(to, to + 800) };
  }, []);

  const replaceTarget = useCallback(
    (target: Target, value: string) => {
      const ed = editorRef.current;
      if (!ed || textRef.current.slice(target.from, target.to) !== target.original) return false;
      ed.replace(target.from, target.to, value);
      notify('Texto reemplazado.', true);
      setSheetOpen(false);
      return true;
    },
    [notify],
  );

  // Fuentes: ver la frase de una afirmación e insertar citas.
  const revealRange = useCallback((from: number, to: number) => {
    const ed = editorRef.current;
    if (!ed) return;
    ed.select(from, to);
    ed.reveal(from);
    if (window.matchMedia('(max-width: 1023px)').matches) setSheetOpen(false);
    else ed.focus();
  }, []);
  const applyEdits = useCallback((edits: { from: number; to: number; insert: string }[]) => {
    editorRef.current?.replaceMany(edits);
  }, []);

  function askRewrite(tone: Tone | 'versions') {
    setTab('rewrite');
    setSheetOpen(true);
    setCommand({ tone, nonce: Date.now() });
  }

  function loadText(next: string) {
    editorRef.current?.setText(next);
    setAiIssues([]);
    deep.reset();
    editorRef.current?.focus();
  }

  // Esc cierra la hoja del móvil.
  useEffect(() => {
    if (!sheetOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setSheetOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sheetOpen]);

  useEffect(() => {
    if (!dragging) return;
    const up = () => setDragging(false);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, [dragging]);

  const langShare = useMemo(() => {
    const total = segments.reduce((s, x) => s + x.length, 0);
    if (!total) return null;
    const by = { en: 0, es: 0 };
    for (const s of segments) by[s.lang] += s.length;
    if (!by.en || !by.es) return null;
    return `Español ${Math.round((by.es / total) * 100)} % · inglés ${Math.round((by.en / total) * 100)} %`;
  }, [segments]);

  const hasText = text.trim().length > 0;
  const offline = useSyncExternalStore(onSyncStatus, syncStatus) === 'offline';
  const name = docName(doc, text);
  const lang: Lang = useMemo(() => {
    const by = { en: 0, es: 0 };
    for (const s of segments) by[s.lang] += s.length;
    return by.en > by.es ? 'en' : 'es';
  }, [segments]);

  // ---------- textos, versiones y exportar ----------
  useEffect(() => {
    if (textSaved !== 'saved' || wasSaved.current === text) return;
    wasSaved.current = text;
    onPatch({ updated: Date.now() });
    if (text.length >= 40) setVersions((v) => pushVersion(v, text, Date.now()));
  }, [text, textSaved, onPatch, setVersions]);
  const keepVersion = () => setVersions((v) => pushVersion(v, textRef.current, Date.now(), true));

  // Modo concentración: solo el texto. El menú de la aplicación lo esconde index.css.
  useEffect(() => {
    document.documentElement.classList.toggle('calm', calm);
    return () => document.documentElement.classList.remove('calm');
  }, [calm]);
  useEffect(() => {
    if (!calm) return;
    // Un Esc que ya cerró algo (un menú, el buscador, un diálogo) no saca además de aquí.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[role="dialog"], [role="menu"], .cm-search')) setCalm(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [calm]);

  async function exportAs(kind: 'docx' | 'pdf' | 'md') {
    const md = assemble(textRef.current, refs, { title: doc.title, style: citeStyle, lang });
    if (kind === 'pdf') return setPrinting(md);
    const file = fileFor(doc, textRef.current, kind);
    try {
      if (kind === 'md') downloadText(file, md, 'text/markdown');
      else downloadBlob(file, await (await import('./docx')).toDocx(md, { title: name, lang }));
      notify(`Descargado ${file}.`);
    } catch (e) {
      notify(`No se ha podido crear el archivo: ${(e as Error).message}`);
    }
  }

  async function openFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 2_000_000) return notify('Ese archivo pasa de 2 MB: no parece un texto.');
    onAdd(file.name.replace(/\.[^.]+$/, ''), (await file.text()).replace(/\r\n?/g, '\n'));
  }

  const stepClaim = (dir: 1 | -1) => {
    const ed = editorRef.current;
    const list = [...claimMarks].sort((a, b) => a.from - b.from);
    if (!ed || !list.length) return;
    const at = ed.selection().from;
    const next = dir === 1 ? (list.find((c) => c.from > at) ?? list[0]!) : (list.findLast((c) => c.from < at) ?? list[list.length - 1]!);
    ed.select(next.from, next.from);
    ed.reveal(next.from);
    setTab('sources');
    openClaim(next.id);
  };
  const hasSelection = sel.from !== sel.to;
  const selectedText = hasSelection && sel.to - sel.from <= 40 ? text.slice(sel.from, sel.to) : '';
  const selectedWord = /^\p{L}[\p{L}'’-]*$/u.test(selectedText) ? selectedText : null;
  /** Idioma del párrafo en esa posición (para el tesauro). */
  const langAt = (pos: number): Lang =>
    segments.find((s) => pos >= s.offset && pos < s.offset + s.length)?.lang ?? (mode === 'en' ? 'en' : 'es');
  const selWords = useMemo(() => (hasSelection ? countWords(deferredText.slice(sel.from, sel.to)) : 0), [deferredText, sel, hasSelection]);
  const aiAvailable = health ? health.ai.available : null;
  const aiCount = useMemo(() => visible.filter((i) => i.source === 'ai').length, [visible]);
  const deepChars = hasSelection ? sel.to - sel.from : text.length;

  // Tarjeta flotante: la sugerencia abierta o, con texto seleccionado, los atajos de la IA.
  let popover = null;
  let anchor = null;
  if (popoverOpen && active) {
    anchor = { from: active.offset, to: active.offset + active.length };
    popover = (
      <IssueCard
        issue={active}
        original={text.slice(active.offset, active.offset + active.length)}
        expanded
        hints={!isMobile}
        onApply={applyFromPopover}
        onDismiss={dismiss}
        onAddWord={addWord}
        onDisableRule={disableRule}
      />
    );
  } else if (selectedWord && !dragging && !isMobile) {
    // Una sola palabra seleccionada (doble clic): sus sinónimos, como en LanguageTool.
    anchor = sel;
    popover = (
      <Synonyms
        word={selectedWord}
        lang={langAt(sel.from)}
        onPick={(w) => {
          editorRef.current?.replace(sel.from, sel.to, w);
          editorRef.current?.focus();
        }}
      >
        {aiAvailable !== false && (
          <button
            type="button"
            className="link"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              // Como LanguageTool: de la palabra se pasa a reescribir la frase entera.
              const { from, to } = sentenceAround(text, sel.from, sel.to);
              editorRef.current?.select(from, to);
              askRewrite('versions');
            }}
          >
            Ver versiones de la frase
          </button>
        )}
      </Synonyms>
    );
  } else if (hasSelection && !dragging && !isMobile && aiAvailable !== false && sel.to - sel.from >= 12) {
    anchor = sel;
    popover = (
      <div className="seltools" role="toolbar" aria-label="Reescribir la selección con IA">
        <button type="button" onClick={() => askRewrite('improve')}>Corregir</button>
        <button type="button" onClick={() => askRewrite('fluent')}>Más natural</button>
        <button type="button" onClick={() => askRewrite('shorter')}>Más corto</button>
        <button type="button" onClick={() => askRewrite('versions')}>3 versiones</button>
        <button type="button" onClick={() => navigate(`/preguntar?q=${encodeURIComponent(text.slice(sel.from, sel.to).slice(0, 400))}`)}>Preguntar</button>
        <button
          type="button"
          onClick={() => {
            setTab('rewrite');
            requestAnimationFrame(() => document.getElementById('ask-input')?.focus());
          }}
        >
          Otra cosa…
        </button>
      </div>
    );
  }

  return (
    <div className="write app">
      <h1 className="visually-hidden">Escribir: {name}</h1>
      <header className="topbar">
        <Menu
          align="start"
          trigger={
            <button type="button" className="btn doc-switch" aria-label={`Tus textos. Abierto: ${name}`}>
              <span>{name}</span>
              <ChevronDown aria-hidden />
            </button>
          }
          items={[
            { label: 'Texto nuevo', icon: <FilePlus2 />, onSelect: () => onAdd() },
            { label: 'Abrir un archivo de texto…', icon: <FolderOpen />, onSelect: () => fileRef.current?.click() },
            ...[...docs]
              .sort((a, b) => b.updated - a.updated)
              .map((d) => ({
                key: d.id,
                label: d.id === doc.id ? name : docName(d),
                icon: d.id === doc.id ? <Check /> : <span className="size-4" />,
                onSelect: () => onOpen(d.id),
              })),
          ]}
        />
        <input
          ref={fileRef}
          type="file"
          accept=".md,.markdown,.txt,text/plain,text/markdown"
          hidden
          onChange={(e) => {
            void openFile(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <div className="controls">
          <div className="segmented" role="radiogroup" aria-label="Idioma del texto">
            {(
              [
                ['auto', <>Detectar<span className="wide"> idioma</span></>],
                ['es', 'Español'],
                ['en', 'Inglés'],
              ] as const
            ).map(([id, label]) => (
              <button key={id} type="button" role="radio" aria-checked={mode === id} onClick={() => setMode(id)}>
                {label}
              </button>
            ))}
          </div>
          {(mode === 'en' || segments.some((s) => s.lang === 'en')) && (
          <select
            className="select"
            value={enVariant}
            onChange={(e) => setEnVariant(e.target.value as EnVariant)}
            aria-label="Variante del inglés"
          >
            <option value="en-US">Inglés de EE. UU.</option>
            <option value="en-GB">Inglés británico</option>
          </select>
          )}
        </div>
        <Status status={status} error={error} progress={progress} onRetry={retry} />
        <div className="doc-actions">
          <Menu
            trigger={
              <button type="button" className="btn" disabled={!hasText}>
                <Download aria-hidden /> Exportar
              </button>
            }
            items={[
              { label: 'Word (.docx)', icon: <Download />, onSelect: () => void exportAs('docx') },
              { label: 'PDF (imprimir)', icon: <Printer />, onSelect: () => void exportAs('pdf') },
              { label: 'Markdown (.md)', icon: <Download />, onSelect: () => void exportAs('md') },
              {
                label: 'Copiar el texto',
                icon: <Copy />,
                onSelect: () => void navigator.clipboard.writeText(textRef.current).then(() => notify('Texto copiado.'), () => notify('El navegador no deja copiar.')),
              },
            ]}
          />
          <Menu
            trigger={
              <button type="button" className="btn btn-ghost btn-square" aria-label="Más acciones del texto">
                <MoreHorizontal aria-hidden />
              </button>
            }
            items={[
              { label: 'Versiones anteriores', icon: <History />, onSelect: () => setDialog('versions') },
              {
                label: 'Vaciar el texto',
                icon: <Eraser />,
                disabled: !hasText,
                onSelect: () => {
                  keepVersion();
                  loadText('');
                  notify('Texto borrado.', true);
                },
              },
              { label: 'Eliminar este texto…', icon: <Trash2 />, danger: true, onSelect: () => setDialog('remove') },
            ]}
          />
        </div>
      </header>

      <div className="layout">
        <section
          className={`paper${hasText ? '' : ' is-empty'}`}
          // Mientras se arrastra para seleccionar no se enseña la barra flotante (bailaría).
          onPointerDown={(e) => {
            if (!(e.target as HTMLElement).closest('.popover, .tools')) setDragging(true);
          }}
        >
          <div className="tools" role="toolbar" aria-label="Formato">
            {TOOLS.map((t) => (
              <Tool key={t.format} label={t.label} keys={t.keys} onClick={() => editorRef.current?.format(t.format)}>
                <t.icon aria-hidden />
              </Tool>
            ))}
            <span className="tools-gap" />
            <button type="button" className="tool tool-text" onClick={() => setDialog('cite')}>
              <BookMarked aria-hidden /> Citar
            </button>
            <Tool label="Buscar y reemplazar" keys="Ctrl+F" onClick={() => editorRef.current?.openSearch()}>
              <Search aria-hidden />
            </Tool>
            <Tool label={calm ? 'Salir de concentración' : 'Concentrarse en el texto'} pressed={calm} onClick={() => setCalm(!calm)}>
              {calm ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}
            </Tool>
          </div>
          <input
            className="doc-title"
            value={doc.title}
            maxLength={200}
            placeholder="Título"
            aria-label="Título del texto"
            onChange={(e) => onPatch({ title: e.target.value })}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
              e.preventDefault();
              editorRef.current?.focus();
            }}
          />
          <Editor
            ref={editorRef}
            initialText={initialText}
            issues={visible}
            activeId={hoverId ?? activeId}
            popover={popover}
            anchor={anchor}
            onChange={handleChange}
            onSelection={handleSelection}
            onPick={pick}
            onStep={step}
            onAccept={acceptActive}
            onClaimStep={stepClaim}
            claims={claimMarks}
            onClaim={tab === 'sources' ? openClaim : undefined}
          />
          {!hasText && (
            <div className="starter">
              <p>
                PERFACT corrige lo que escribes y busca papers y datos oficiales a favor y en contra de cada afirmación, con la frase
                exacta de cada fuente.
              </p>
              <button type="button" className="link" onClick={() => loadText(SAMPLE)}>
                Probar con un texto de ejemplo
              </button>{' '}
              <button type="button" className="link" onClick={() => fileRef.current?.click()}>
                Abrir un archivo
              </button>
            </div>
          )}
          <footer className="stats">
            {hasSelection ? (
              <span>
                {selWords.toLocaleString('es')} {selWords === 1 ? 'palabra seleccionada' : 'palabras seleccionadas'}
              </span>
            ) : (
              <span>
                {words.toLocaleString('es')} {doc.goal ? `de ${doc.goal.toLocaleString('es')} ` : ''}
                {words === 1 && !doc.goal ? 'palabra' : 'palabras'}
              </span>
            )}
            <Goal words={words} goal={doc.goal} onChange={(goal) => onPatch({ goal })} />
            <span>{text.length.toLocaleString('es')} caracteres</span>
            {words > 0 && <span>{Math.max(1, Math.round(words / 230))} min de lectura</span>}
            {langShare && <span>{langShare}</span>}
            {hasText && (
              <span className={`saved is-${textSaved}`} role="status" title={offline ? 'PERFACT no responde: se subirá cuando vuelva' : 'En este navegador y en la base de PERFACT'}>
                {textSaved === 'saved' ? (offline ? 'Guardado solo en este navegador' : 'Guardado') : textSaved === 'pending' ? 'Guardando…' : 'Sin guardar: el navegador no deja guardar'}
              </span>
            )}
          </footer>
        </section>

        {sheetOpen && <div className="sheet-backdrop" onClick={() => setSheetOpen(false)} />}
        <aside className={`panel${sheetOpen ? ' is-open' : ''}`} aria-label="Sugerencias, reescritura y fuentes">
          <Tabs.Root value={tab} onValueChange={(v) => setTab(v as typeof tab)}>
          <div className="tabs">
            <Tabs.List className="tablist" activateOnFocus aria-label="Herramientas del texto">
              <Tabs.Tab value="issues">
                Sugerencias {visible.length > 0 && <span className="badge">{visible.length}</span>}
              </Tabs.Tab>
              <Tabs.Tab value="sources">Fuentes</Tabs.Tab>
              <Tabs.Tab value="rewrite">Reescribir</Tabs.Tab>
            </Tabs.List>
            <button type="button" className="sheet-close" onClick={() => setSheetOpen(false)} aria-label="Cerrar panel">
              Cerrar
            </button>
          </div>

          <Tabs.Panel value="issues" keepMounted className="issues" id="pane-issues">
            <div className="summary">
              <p className="summary-title">
                {!hasText
                  ? 'Sin texto'
                  : visible.length > 0
                    ? `${visible.length.toLocaleString('es')} ${visible.length === 1 ? 'sugerencia' : 'sugerencias'}`
                    : status === 'error'
                      ? 'No se ha podido revisar'
                      : status === 'done'
                        ? 'Todo en orden'
                        : 'Revisando…'}
              </p>
              {hasText && (status === 'done' || visible.length > 0) && (
                <p className="summary-score" title="Nota de 0 a 100 según los fallos por cada 100 palabras">
                  <b>{score}</b>
                  <span>/100</span>
                </p>
              )}
            </div>

            {visible.length > 0 && (
              <div className="filters" role="group" aria-label="Filtrar por categoría">
                <button type="button" className={filter === 'all' ? 'chip is-on' : 'chip'} aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>
                  Todas <b>{visible.length}</b>
                </button>
                {CATEGORIES.filter((c) => counts[c.id] > 0).map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    title={c.hint}
                    aria-pressed={filter === c.id}
                    className={`chip chip-${c.id}${filter === c.id ? ' is-on' : ''}`}
                    onClick={() => setFilter(filter === c.id ? 'all' : c.id)}
                  >
                    <span className="chip-dot" aria-hidden="true" />
                    {c.label} <b>{counts[c.id]}</b>
                  </button>
                ))}
              </div>
            )}

            {clearFixes.length > 1 && (
              <button type="button" className="btn btn-block" onClick={acceptAll} title="Aplica las correcciones que solo tienen una propuesta">
                Aplicar {clearFixes.length} correcciones claras
              </button>
            )}

            <ul className="card-list" onMouseLeave={() => setHoverId(null)}>
              {shown.map((i) => (
                <li key={i.id} id={`card-${i.id}`}>
                  <IssueCard
                    issue={i}
                    original={text.slice(i.offset, i.offset + i.length)}
                    expanded={i.id === activeId && !popoverOpen}
                    current={i.id === activeId}
                    onSelect={selectFromList}
                    onHover={setHoverId}
                    onApply={applyFromList}
                    onDismiss={dismiss}
                    onAddWord={addWord}
                    onDisableRule={disableRule}
                  />
                </li>
              ))}
            </ul>
            {listed.length > shown.length && (
              <button type="button" className="btn btn-block more" onClick={() => setLimit((n) => n + PAGE * 2)}>
                Ver más ({(listed.length - shown.length).toLocaleString('es')})
              </button>
            )}
            {hasText && status === 'done' && visible.length === 0 && (
              <p className="empty">Las reglas no encuentran nada que corregir.</p>
            )}
            {!hasText && <p className="empty">Escribe o pega un texto y aquí aparecerán las correcciones.</p>}

            {words >= 30 && claimMarks.length === 0 && (
              <div className="deep">
                <p className="deep-title">¿Se sostiene lo que dices?</p>
                <p className="deep-text">PERFACT busca papers y datos oficiales a favor y en contra de cada afirmación y te da la cita.</p>
                <button type="button" className="btn" onClick={() => setTab('sources')}>
                  Ir a Fuentes
                </button>
              </div>
            )}

            {hasText && aiAvailable !== false && (
              <div className="deep">
                <p className="deep-title">Revisión a fondo con IA</p>
                {deep.state.phase === 'running' ? (
                  <>
                    <p className="deep-text" role="status">
                      <span className="spinner" aria-hidden="true" /> Claude está leyendo {hasSelection ? 'la selección' : 'el texto'}
                      {deep.state.total > 1 ? ` (parte ${Math.min(deep.state.done + 1, deep.state.total)} de ${deep.state.total})` : ''}…
                    </p>
                    <button type="button" className="btn" onClick={deep.stop}>
                      Parar
                    </button>
                  </>
                ) : (
                  <>
                    <p className="deep-text">
                      {deep.state.phase === 'done'
                        ? aiCount > 0
                          ? `Claude ha encontrado ${aiCount} ${aiCount === 1 ? 'cosa' : 'cosas'} que las reglas no veían. ${aiCount === 1 ? 'Está' : 'Están'} en la lista, con la etiqueta IA.`
                          : 'Claude no ha encontrado nada más que corregir.'
                        : deep.state.phase === 'error'
                          ? deep.state.msg
                          : 'Claude lee el texto como un corrector y busca lo que las reglas no ven: concordancias, falsos amigos, frases calcadas del otro idioma. El texto se envía a Anthropic.'}
                    </p>
                    <button
                      type="button"
                      className="btn"
                      disabled={deepChars > MAX_DEEP_CHARS || aiAvailable === null}
                      onClick={startDeepCheck}
                      title={deepChars > MAX_DEEP_CHARS ? 'Selecciona una parte del texto (máx. 60 000 caracteres)' : undefined}
                    >
                      {hasSelection ? 'Revisar la selección' : deep.state.phase === 'idle' ? 'Revisar a fondo' : 'Revisar otra vez'}
                    </button>
                    {deepChars > MAX_DEEP_CHARS && <p className="deep-text">Es mucho texto para una sola pasada: selecciona una parte.</p>}
                  </>
                )}
              </div>
            )}

            <details className="settings">
              <summary>Ajustes y diccionario</summary>
              <label className="toggle">
                <input type="checkbox" checked={picky} onChange={(e) => setPicky(e.target.checked)} />
                <span>
                  Modo exigente
                  <small>Añade avisos de estilo para textos formales: frases de más de 40 palabras y fórmulas de relleno.</small>
                </span>
              </label>

              <h3>Diccionario personal</h3>
              {dictionary.length === 0 ? (
                <p className="settings-empty">Vacío. Añade palabras desde la tarjeta de una falta de ortografía.</p>
              ) : (
                <ul className="tokens">
                  {dictionary.map((w) => (
                    <li key={w}>
                      {w}
                      <button type="button" aria-label={`Quitar «${w}» del diccionario`} onClick={() => setDictionary((d) => d.filter((x) => x !== w))}>
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              {disabledRules.length > 0 && (
                <>
                  <h3>Reglas desactivadas</h3>
                  <ul className="tokens">
                    {disabledRules.map((r) => (
                      <li key={r.id} title={r.id}>
                        {r.title} <small>{r.id.toLowerCase().replace(/_/g, ' ')}</small>
                        <button type="button" aria-label={`Reactivar la regla ${r.id}`} onClick={() => setDisabledRules((d) => d.filter((x) => x.id !== r.id))}>
                          ×
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}

              {dismissed.length > 0 && (
                <p className="settings-row">
                  {dismissed.length} {dismissed.length === 1 ? 'sugerencia ignorada' : 'sugerencias ignoradas'}.{' '}
                  <button type="button" className="link" onClick={() => setDismissed([])}>
                    Volver a mostrarlas
                  </button>
                </p>
              )}

              {health && (
                <p className="settings-note">
                  {health.languagetool.local
                    ? 'LanguageTool corre en tu equipo: el texto no sale de él al revisarlo.'
                    : health.languagetool.premium
                      ? 'Usas tu cuenta Premium de LanguageTool.'
                      : 'Usas la API pública de LanguageTool: el texto se envía a sus servidores y los textos largos se revisan por partes. El README explica cómo instalarlo en tu equipo, sin límites.'}
                </p>
              )}
            </details>
          </Tabs.Panel>

          <Tabs.Panel value="rewrite" keepMounted id="pane-rewrite">
            <Rewrite
              getTarget={getTarget}
              selectionWords={selWords}
              totalChars={text.length}
              available={aiAvailable}
              unavailableReason={health?.ai.reason}
              command={command}
              onReplace={replaceTarget}
              onCopied={() => notify('Copiado.')}
            />
          </Tabs.Panel>

          <Tabs.Panel value="sources" keepMounted id="pane-sources">
            <Sources
              docId={doc.id}
              refs={refs}
              setRefs={setRefs}
              citeStyle={citeStyle}
              onCiteStyle={setCiteStyle}
              text={text}
              onReveal={revealRange}
              onEdits={applyEdits}
              notify={notify}
              onClaims={setClaimMarks}
              focus={claimFocus}
            />
          </Tabs.Panel>
          </Tabs.Root>
        </aside>
      </div>

      <nav className="bottombar" aria-label="Sugerencias">
        <button type="button" className="bar-step" onClick={() => step(-1)} disabled={visible.length === 0} aria-label="Sugerencia anterior">
          ‹
        </button>
        <button
          type="button"
          className="bar-main"
          onClick={() => {
            setTab('issues');
            setSheetOpen(true);
          }}
        >
          {visible.length > 0 ? (
            <>
              <b>{visible.length}</b> {visible.length === 1 ? 'sugerencia' : 'sugerencias'}
            </>
          ) : status === 'done' ? (
            'Todo en orden'
          ) : hasText ? (
            'Revisando…'
          ) : (
            'Sugerencias'
          )}
        </button>
        <button type="button" className="bar-step" onClick={() => step(1)} disabled={visible.length === 0} aria-label="Sugerencia siguiente">
          ›
        </button>
        <button
          type="button"
          className="bar-ai"
          onClick={() => {
            setTab('rewrite');
            setSheetOpen(true);
          }}
        >
          Reescribir
        </button>
        <button
          type="button"
          className="bar-sources"
          onClick={() => {
            setTab('sources');
            setSheetOpen(true);
          }}
        >
          Fuentes
        </button>
      </nav>

      <Versions
        open={dialog === 'versions'}
        onClose={() => setDialog(null)}
        versions={versions}
        onRestore={(v) => {
          keepVersion();
          loadText(v.text);
          setDialog(null);
          notify('Versión recuperada.', true);
        }}
      />
      <CitePicker
        open={dialog === 'cite'}
        onClose={() => setDialog(null)}
        lang={lang}
        onPick={(card, ref) => {
          const at = editorRef.current!.selection().from;
          editorRef.current!.insert(spaced(card.intext, textRef.current[at - 1], textRef.current[editorRef.current!.selection().to]));
          setRefs((r) => addRefs(r, [ref]));
          setDialog(null);
          notify('Cita añadida.', true);
        }}
      />
      <Dialog
        open={dialog === 'remove'}
        onOpenChange={(o) => !o && setDialog(null)}
        title={`¿Eliminar «${name}»?`}
        description="Se borran el texto, sus versiones, sus fuentes y sus referencias. No se puede deshacer."
      >
        <div className="flex justify-end gap-2">
          <button className="btn" onClick={() => setDialog(null)}>
            Cancelar
          </button>
          <button className="btn btn-danger" onClick={onRemove}>
            Eliminar
          </button>
        </div>
      </Dialog>
      {printing !== null && <PrintArticle markdown={printing} name={name} onDone={() => setPrinting(null)} />}

      <div className="toast-zone" aria-live="polite">
        {toast && (
          <div className="toast" key={toast.id}>
            {toast.msg}
            {toast.undo && (
              <button
                type="button"
                onClick={() => {
                  editorRef.current?.undo();
                  setToast(null);
                }}
              >
                Deshacer
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Tool({ label, keys, pressed, onClick, children }: { label: string; keys?: string; pressed?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Tip label={keys ? `${label} (${keys})` : label}>
      {/* Sin quitarle el foco al texto: el formato va a lo que está seleccionado. */}
      <button type="button" className="tool" aria-label={label} aria-pressed={pressed} onMouseDown={(e) => e.preventDefault()} onClick={onClick}>
        {children}
      </button>
    </Tip>
  );
}

/** Meta de palabras: un botón que se vuelve campo, y una raya con lo que llevas. */
function Goal({ words, goal, onChange }: { words: number; goal?: number; onChange: (goal: number | undefined) => void }) {
  const [editing, setEditing] = useState(false);
  if (editing)
    return (
      <input
        className="goal-input"
        type="number"
        min={0}
        step={100}
        autoFocus
        defaultValue={goal}
        placeholder="1000"
        aria-label="Meta de palabras"
        onBlur={(e) => {
          const n = Math.round(Number(e.target.value));
          onChange(n > 0 ? n : undefined);
          setEditing(false);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
        }}
      />
    );
  return (
    <button type="button" className="link goal" onClick={() => setEditing(true)}>
      {goal ? (
        <>
          <span className="goal-bar" aria-hidden="true">
            <span style={{ width: `${Math.min(100, (words / goal) * 100)}%` }} />
          </span>
          {Math.floor((words / goal) * 100)} %
        </>
      ) : (
        'Poner meta'
      )}
    </button>
  );
}

function Status({
  status,
  error,
  progress,
  onRetry,
}: {
  status: CheckStatus;
  error: string | null;
  progress: { checked: number; total: number } | null;
  onRetry: () => void;
}) {
  if (status === 'error')
    return (
      <div className="status status-error" role="alert">
        <span>{error}</span>
        <button type="button" className="link" onClick={onRetry}>
          Reintentar
        </button>
      </div>
    );
  const busy = status === 'checking' || status === 'pending';
  const label = progress
    ? `Revisando… ${Math.round((progress.checked / Math.max(1, progress.total)) * 100)} %`
    : busy
      ? error ?? 'Revisando…'
      : status === 'done'
        ? 'Revisado'
        : '';
  return (
    <div className={`status${busy ? ' is-busy' : ''}`} role="status">
      <span>{label}</span>
    </div>
  );
}
