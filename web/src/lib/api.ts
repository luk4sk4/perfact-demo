// Cliente de la API de investigación. Los tipos reflejan lo que devuelve research/src/perfact/app.py.

export class ApiError extends Error {
  status: number
  retryAt?: number
  constructor(status: number, message: string, retryAt?: number) {
    super(message)
    this.status = status
    this.retryAt = retryAt
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, init)
  } catch {
    throw new ApiError(0, 'No llego al servidor de PERFACT. ¿Sigue abierto?')
  }
  if (res.status === 401) location.reload() // la sesión ha caducado: al recargar sale la contraseña
  if (!res.ok) {
    let detail = `Error ${res.status}`
    let retryAt: number | undefined
    try {
      const body = await res.json()
      if (typeof body.detail === 'string') detail = body.detail
      retryAt = body.retry_at
    } catch {
      /* respuesta sin JSON */
    }
    throw new ApiError(res.status, detail, retryAt)
  }
  return res.json() as Promise<T>
}

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
})

// --- tipos ----------------------------------------------------------------------------

export type Source = 'fulltext' | 'abstract'

export interface Links {
  direct: string | null
  proxy: string | null
  open_pdf: string | null
}

export interface Paper {
  id: number
  title: string
  authors: string[]
  year: number | null
  published: string | null
  venue: string | null
  abstract: string | null
  tldr: string | null
  citation_count: number | null
  doi: string | null
  arxiv_id: string | null
  url: string | null
  oa_pdf_url: string | null
  pub_types: string[]
  in_library: boolean
  fulltext: boolean
  pdf_pages: number | null
  pdf_origin: 'upload' | 'zotero' | 'open-access' | null
  label: string
  links: Links
}

/** Dónde está una cita: rectángulos en el PDF o tramos del abstract. */
export interface Locator {
  page?: number
  rects?: { page: number; rect: [number, number, number, number] }[]
  page_size?: [number, number]
  spans?: [number, number][]
}

export interface Quote {
  quote: string
  source: Source
  page: number | null
  section: string | null
  chunk_id: number | null
  locator: Locator
}

export interface Evidence extends Quote {
  id: string
  paper_id: number
  claim: string
}

export type Stance = 'yes' | 'no' | 'mixed' | 'unclear' | 'not_addressed'
export type Support = 'supported' | 'partial' | 'unchecked' | 'checking' | 'none'

export interface Sentence {
  text: string
  evidence: string[]
  support: Support
  support_note?: string
}

export interface Quality {
  type: string
  type_label: string
  score: number
  max: number
  from: Source
  signals: { key: string; label: string; value: boolean | null }[]
}

export interface PaperSource {
  paper_id: number
  relevance: number
  source: Source
  stance: Stance
  stance_evidence: Quote | null
  quality: Quality
  setup: Quote | null
  missing: { importance: number; what: string }
  discarded: number
  reused: boolean
  findings: string[]
  /** Qué hace el paper frente a la pregunta, en una línea (análisis anteriores: no la traen). */
  note?: string
}

/** Por qué un paper es tuyo en esta pregunta: lo añadiste o trajiste su texto completo. */
export type MineWhy = 'added' | 'fulltext'

/** Qué pasó en el análisis con un paper tuyo. */
export interface MineOutcome {
  paper_id: number
  why: MineWhy[]
  /** cited: la respuesta lo cita · unused: dio citas que no entraron · nothing: nada de la pregunta · unread: no se pudo leer */
  status: 'cited' | 'unused' | 'nothing' | 'unread'
  reason?: 'no_text' | 'error'
  /** Índices de las frases de la respuesta que lo citan. */
  sentences: number[]
  /** Ids de sus hallazgos comprobados que no entraron en la respuesta. */
  unused: string[]
  note: string
}

export interface Consensus {
  n: number
  counts: Record<'yes' | 'mixed' | 'no' | 'unclear', number>
  weighted: Record<'yes' | 'mixed' | 'no' | 'unclear', number>
  verdict: 'yes' | 'no' | 'mixed' | 'insufficient'
  fulltext: number
}

export interface Gap {
  paper_id: number
  impact: number
  reasons: string[]
}

export interface RunResult {
  question: string
  yes_no: boolean
  language: string
  plan: { english_question: string; queries: string[]; language: string; yes_no: boolean }
  short: string
  answer: Sentence[]
  evidence: Record<string, Evidence>
  sources: PaperSource[]
  consensus: Consensus | null
  discarded_quotes: number
  dropped_sentences: number
  read_errors: number
  unread?: { paper_id: number; reason: 'no_text' | 'error' }[]
  /** Los papers tuyos y qué pasó con cada uno (análisis anteriores a esto: no lo traen). */
  mine?: MineOutcome[]
  searched: { openalex: number; arxiv: number; crossref?: number; semantic_scholar: number; library: number; notes: string[] } | null
  gaps: Gap[]
}

export interface Diff {
  changed: boolean
  upgraded: number[]
  stance_changes: { paper_id: number; before: Stance; after: Stance }[]
  added_papers: number[]
  removed_papers: number[]
  findings_added: { paper_id: number; claim: string; quote: string; source: Source; evidence_id: string }[]
  findings_removed: { paper_id: number; claim: string; quote: string; source: Source }[]
  sentences: { index: number; status: 'same' | 'changed' | 'new'; before?: string }[]
  sentences_removed: string[]
  short_before: string | null
  short_after: string | null
  consensus_before: Consensus | null
  consensus_after: Consensus | null
}

export interface Stage {
  stage: 'plan' | 'search' | 'collect' | 'read' | 'write' | 'check'
  done?: number
  total?: number
}

export interface Run {
  id: number
  question_id: number
  parent_id: number | null
  /** `collecting`: planeado y buscado, espera a que reúnas los papers y pulses «Hecho». */
  status: 'running' | 'collecting' | 'done' | 'error'
  stage: Stage | null
  error: string | null
  result: RunResult | null
  diff: Diff | null
  stats: { calls_new: number; calls_reused: number } | null
  created_at: number
  finished_at: number | null
  papers: Record<string, Paper>
  /** Mientras reúnes los papers: la lista en orden de parecido con la pregunta (los tuyos, al final y sin nota). */
  collect: { paper_ids: number[]; scores: Record<string, number>; mine?: Record<string, MineWhy[]> } | null
}

export interface Question {
  id: number
  text: string
  mode: string
  created_at: number
  /** Si la pregunta reúne (`waiting`) o reunió (`done`) los papers antes de analizar; null si fue del tirón. */
  collect: 'waiting' | 'done' | null
  run: Run | null
  runs: { id: number; status: string; created_at: number; stats: Run['stats'] }[]
  /** Papers cuyo texto cambió desde el último análisis (o añadidos después). */
  stale: number[]
}

export interface QuestionSummary {
  id: number
  text: string
  created_at: number
  status: Run['status']
  short: string | null
  yes_no: boolean | null
  papers: number
  runs: number
}

export interface SearchResult extends Paper {
  score: number
  similarity: number
}

export interface SearchResponse {
  plan: RunResult['plan']
  report: NonNullable<RunResult['searched']>
  results: SearchResult[]
}

export interface IngestResult {
  file?: string
  ok?: boolean
  error?: string
  paper_id: number
  /** given | arxiv | doi | title | online | unidentified | duplicate */
  matched: string
  new_fulltext: boolean
  paper: Paper
  affected?: { question_id: number; text: string }[]
  /** Preguntas que se están reanalizando con este texto (`queued`: en cuanto termine el análisis en curso). */
  reanalysis?: Reanalysis[]
  /** Subido desde una pregunta que reúne papers: el paper no estaba en su lista y ahora sí. */
  added_to_question?: boolean
}

export interface Reanalysis {
  question_id: number
  run_id: number
  queued: boolean
}

export interface Wanted {
  paper_id: number
  impact: number
  paper: Paper
  questions: { id: number; text: string; impact: number; reason: string }[]
}

export interface ChatBlock {
  text: string
  background: boolean
  unverified: boolean
  quotes: Quote[]
}

export interface ChatMessage {
  id: number
  role: 'user' | 'assistant'
  created_at: number
  text?: string
  crop?: string
  page?: number
  rect?: number[]
  blocks?: ChatBlock[]
  kind?: 'equation' | 'table' | 'figure' | 'algorithm' | 'text'
  latex?: string
  source?: Source
}

export interface Cell {
  value: string | null
  quote: string | null
  source: Source | null
  status: 'done' | 'not_found' | 'rejected' | 'error'
  locator: Locator | null
  stale: boolean
  prev_value: string | null
  prev_source: Source | null
}

export interface Column {
  id: number
  name: string
  instruction: string
}

export interface Table {
  id: number
  name: string
  columns: Column[]
  pending: number
  rows: { paper: Paper; cells: Record<string, Cell> }[]
  progress: { running: boolean; done: number; total: number; error: string | null } | null
}

export interface TableSummary {
  id: number
  name: string
  created_at: number
  papers: number
  columns: number
}

export interface GraphNode extends Paper {
  relation: 'seed' | 'reference' | 'citing' | 'both'
  similarity: number
}

export interface Graph {
  seed: number
  nodes: GraphNode[]
  edges: { source: number; target: number; weight: number }[]
  prior: number[]
  derivative: number[]
  counts: { references: number; citing: number }
}

export interface Alert {
  id: number
  query: string
  created_at: number
  last_checked: number | null
  last_error: string | null
  unseen: number
  hits: (Paper & { score: number; first_seen: number; seen: boolean })[]
}

export interface Status {
  claude: {
    calls_last_hour: number
    max_calls_per_hour: number
    calls_last_day: number
    input_tokens_day: number
    output_tokens_day: number
    cached_answers: number
    paused_until: number | null
    pause_reason: string
  }
  openalex: { remaining_usd?: number; limit_usd?: number; at?: number }
  wanted: number
  alerts_unseen: number
  library: number
  fulltexts: number
}

export interface Settings {
  model_fast: string
  model_smart: string
  concurrency: number
  max_calls_per_hour: number
  papers_per_question: number
  writing_papers_per_topic: number
  proxy_template: string
  contact_email: string
  /** true si hay clave guardada; al guardar se manda el texto nuevo o no se manda. */
  s2_api_key: boolean | string
  openalex_api_key: boolean | string
  zotero_url: string
  zotero_api_key: boolean | string
  zotero_collection: string
  language: string
}

// --- llamadas ---------------------------------------------------------------------------

export const api = {
  status: () => request<Status>('/api/status'),
  settings: () => request<Settings>('/api/settings'),
  session: () => request<{ password: boolean }>('/api/session'),
  logout: () => request<{ ok: boolean }>('/logout', { method: 'POST' }),
  saveSettings: (values: Partial<Settings>) => request<Settings>('/api/settings', json('PUT', values)),

  search: (q: string) => request<SearchResponse>('/api/search', json('POST', { q })),

  questions: () => request<QuestionSummary[]>('/api/questions'),
  ask: (text: string, mode: 'auto' | 'answer' | 'consensus', collect: boolean) =>
    request<{ question_id: number; run_id: number }>('/api/questions', json('POST', { text, mode, collect })),
  start: (id: number) => request<{ question_id: number; run_id: number }>(`/api/questions/${id}/start`, { method: 'POST' }),
  questionAddPaper: (id: number, add: { identifier: string } | { paper_id: number }) =>
    request<Paper & { added_to_question: boolean }>(`/api/questions/${id}/papers`, json('POST', add)),
  questionRemovePaper: (id: number, paperId: number) =>
    request<{ ok: boolean }>(`/api/questions/${id}/papers/${paperId}`, { method: 'DELETE' }),
  question: (id: number, run?: number) => request<Question>(`/api/questions/${id}${run ? `?run=${run}` : ''}`),
  reanalyze: (id: number, addPaperIds: number[] = []) =>
    request<{ question_id: number; run_id: number }>(
      `/api/questions/${id}/reanalyze`,
      json('POST', { add_paper_ids: addPaperIds }),
    ),
  deleteQuestion: (id: number) => request<{ ok: boolean }>(`/api/questions/${id}`, { method: 'DELETE' }),
  suggestions: (questionId: number, paperId: number) =>
    request<SearchResult[]>(`/api/questions/${questionId}/suggestions?paper_id=${paperId}`),

  papers: (scope: 'library' | 'fulltext' = 'library') => request<Paper[]>(`/api/papers?scope=${scope}`),
  paper: (id: number) =>
    request<Paper & { questions: { id: number; text: string }[]; page_sizes: [number, number][] }>(`/api/papers/${id}`),
  addPaper: (identifier: string) => request<Paper>('/api/papers/add', json('POST', { identifier })),
  savePaper: (id: number, saved: boolean) => request<Paper>(`/api/papers/${id}/save`, json('POST', { saved })),
  upload: (files: File[], paperId?: number, questionId?: number) => {
    const form = new FormData()
    for (const f of files) form.append('files', f)
    if (paperId != null) form.append('paper_id', String(paperId))
    if (questionId != null) form.append('question_id', String(questionId))
    return request<IngestResult[]>('/api/papers/upload', { method: 'POST', body: form })
  },
  fetchOpen: (id: number) => request<IngestResult>(`/api/papers/${id}/fetch-open`, { method: 'POST' }),
  dropFulltext: (id: number) => request<Paper>(`/api/papers/${id}/fulltext`, { method: 'DELETE' }),
  pdfUrl: (id: number) => `/api/papers/${id}/pdf`,
  wanted: () => request<Wanted[]>('/api/wanted'),
  exportUrl: (ids: number[], format: 'ris' | 'bibtex') => `/api/export?ids=${ids.join(',')}&format=${format}`,

  /** Con clave de zotero.org vienen `account` y `problem`; sin ella es el Zotero de este ordenador. */
  zoteroStatus: () => request<{ running: boolean; local_api: boolean; account?: string; problem?: string }>('/api/zotero/status'),
  zoteroCollections: () => request<{ key: string; name: string }[]>('/api/zotero/collections'),
  zoteroSend: (paperIds: number[]) => request<{ sent: number }>('/api/zotero/send', json('POST', { paper_ids: paperIds })),
  zoteroSync: () =>
    request<{
      found: number
      skipped: number
      errors: string[]
      added: { paper_id: number; title: string; affected: { question_id: number; text: string }[] }[]
      reanalysis: Reanalysis[]
    }>('/api/zotero/sync', { method: 'POST' }),

  chat: (paperId: number) => request<ChatMessage[]>(`/api/papers/${paperId}/chat`),
  chatAsk: (paperId: number, message: string) =>
    request<ChatMessage[]>(`/api/papers/${paperId}/chat`, json('POST', { message })),
  chatExplain: (paperId: number, page: number, rect: number[]) =>
    request<ChatMessage[]>(`/api/papers/${paperId}/explain`, json('POST', { page, rect })),
  chatClear: (paperId: number) => request<{ ok: boolean }>(`/api/papers/${paperId}/chat`, { method: 'DELETE' }),
  cropUrl: (name: string) => `/api/crops/${name}`,

  tables: () => request<TableSummary[]>('/api/tables'),
  tablePresets: () => request<{ name: string; instruction: string }[]>('/api/tables/presets'),
  createTable: (name: string, paperIds: number[]) =>
    request<Table>('/api/tables', json('POST', { name, paper_ids: paperIds })),
  table: (id: number) => request<Table>(`/api/tables/${id}`),
  renameTable: (id: number, name: string) => request<Table>(`/api/tables/${id}`, json('PATCH', { name })),
  deleteTable: (id: number) => request<{ ok: boolean }>(`/api/tables/${id}`, { method: 'DELETE' }),
  addColumn: (id: number, name: string, instruction: string) =>
    request<Table>(`/api/tables/${id}/columns`, json('POST', { name, instruction })),
  updateColumn: (id: number, columnId: number, name: string, instruction: string) =>
    request<Table>(`/api/tables/${id}/columns/${columnId}`, json('PUT', { name, instruction })),
  deleteColumn: (id: number, columnId: number) =>
    request<Table>(`/api/tables/${id}/columns/${columnId}`, { method: 'DELETE' }),
  tableAddPapers: (id: number, paperIds: number[]) =>
    request<Table>(`/api/tables/${id}/papers`, json('POST', { paper_ids: paperIds })),
  tableRemovePaper: (id: number, paperId: number) =>
    request<Table>(`/api/tables/${id}/papers/${paperId}`, { method: 'DELETE' }),
  fillTable: (id: number) => request<Table>(`/api/tables/${id}/fill`, { method: 'POST' }),
  tableCsvUrl: (id: number) => `/api/tables/${id}/csv`,

  graph: (paperId: number) => request<Graph>(`/api/papers/${paperId}/graph`),

  alerts: () => request<Alert[]>('/api/alerts'),
  createAlert: (query: string) => request<Alert[]>('/api/alerts', json('POST', { query })),
  checkAlert: (id: number) => request<{ new: number; alerts: Alert[] }>(`/api/alerts/${id}/check`, { method: 'POST' }),
  seenAlert: (id: number) => request<Alert[]>(`/api/alerts/${id}/seen`, { method: 'POST' }),
  deleteAlert: (id: number) => request<Alert[]>(`/api/alerts/${id}`, { method: 'DELETE' }),
}

// --- formato ----------------------------------------------------------------------------

export function authorsLine(p: Pick<Paper, 'authors'>, max = 3): string {
  if (!p.authors.length) return 'Autoría desconocida'
  if (p.authors.length <= max) return p.authors.join(', ')
  return `${p.authors.slice(0, max).join(', ')} y ${p.authors.length - max} más`
}

export function when(ts: number): string {
  const d = new Date(ts * 1000)
  const days = Math.floor((Date.now() - d.getTime()) / 86400000)
  const time = d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
  if (days < 1 && d.getDate() === new Date().getDate()) return `hoy, ${time}`
  if (days < 2) return `ayer, ${time}`
  return d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: days > 300 ? 'numeric' : undefined })
}

export const num = (n: number | null | undefined) => (n == null ? '—' : n.toLocaleString('es-ES'))
