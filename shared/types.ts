// Tipos compartidos entre el servidor y el cliente.

export type Lang = 'en' | 'es';
export type LangMode = 'auto' | Lang;
export type EnVariant = 'en-US' | 'en-GB';

/** Las cuatro familias de sugerencias, al estilo de los correctores comerciales. */
export type Category = 'correctness' | 'clarity' | 'engagement' | 'delivery';

export interface Issue {
  id: string;
  /** Posición absoluta en el texto completo (en unidades UTF-16, como String.slice). */
  offset: number;
  length: number;
  /** Explicación de la regla (LanguageTool la da en el idioma del texto; la IA, en español). */
  message: string;
  /** Rótulo corto en español: «Ortografía», «Concordancia»… */
  title: string;
  replacements: string[];
  category: Category;
  ruleId: string;
  /** issueType de LanguageTool: misspelling, grammar, style, typographical… */
  issueType: string;
  lang: Lang;
  /** Quién la encontró: las reglas de LanguageTool o la revisión a fondo con IA. */
  source: 'lt' | 'ai';
  /** Página que explica la regla, si la hay. */
  url?: string;
}

export interface Segment {
  offset: number;
  length: number;
  lang: Lang;
}

export interface CheckRequest {
  text: string;
  mode: LangMode;
  enVariant: EnVariant;
  /** Modo exigente: añade las reglas de estilo para texto formal (level=picky). */
  picky?: boolean;
}

export interface CheckResponse {
  issues: Issue[];
  segments: Segment[];
  /** Presente si aún quedan párrafos por revisar (cuota de la API pública): volver a pedir. */
  incomplete?: { retryAfterMs: number; checked: number; total: number };
}

/** Cada línea del stream de /api/deep-check (NDJSON). */
export type DeepCheckEvent =
  | { t: 'issues'; issues: Issue[]; done: number; total: number }
  | { t: 'done' }
  | { t: 'error'; msg: string };

export interface DeepCheckRequest {
  text: string;
  mode: LangMode;
  /** Desplazamiento del fragmento dentro del documento (para devolver offsets absolutos). */
  offset?: number;
}

export type Tone = 'improve' | 'formal' | 'friendly' | 'shorter' | 'clearer' | 'fluent' | 'translate' | 'custom';

export interface RewriteRequest {
  text: string;
  tone: Tone;
  /** Instrucción libre del usuario (obligatoria con tone = 'custom'). */
  instruction?: string;
  /** Texto de alrededor, solo como contexto: no se reescribe. */
  before?: string;
  after?: string;
  /** Versiones ya propuestas, para que «Otra versión» sea de verdad distinta. */
  avoid?: string[];
}

/** Cada línea del stream de /api/rewrite es uno de estos objetos (NDJSON). */
export type RewriteEvent =
  | { t: 'delta'; v: string }
  | { t: 'done' }
  | { t: 'error'; msg: string };

export interface Health {
  ok: true;
  languagetool: { url: string; local: boolean; premium: boolean };
  ai: { available: boolean; reason?: string };
}

/** Un sentido de la palabra y sus sinónimos (del tesauro de LibreOffice). */
export interface SynonymGroup {
  /** Categoría gramatical si el tesauro la da (el de inglés sí, el de español no). */
  pos?: string;
  words: string[];
}

export interface SynonymsRequest {
  word: string;
  lang: Lang;
}

export interface SynonymsResponse {
  word: string;
  lang: Lang;
  /** Forma de diccionario que se encontró («problemas» → «problema»). */
  lemma?: string;
  groups: SynonymGroup[];
  /** false si el tesauro de ese idioma no está descargado (npm run thesaurus). */
  available: boolean;
}
