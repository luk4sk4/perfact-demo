// Lo inventado de la demo: papers, una pregunta contestada, un texto con sus fuentes y una tabla.
// Nada de esto existe. Los DOI usan 10.5555, el prefijo reservado para ejemplos.
import type { Alert, ChatBlock, ChatMessage, Graph, Paper, PaperSource, Quality, Quote, RunResult, Stance, Table, Wanted } from '../web/src/lib/api';
import type { Claim, DataEvidence, Evidence as WEvidence, PaperCard, SourcesResult } from '../web/src/write/research';
import places from './papers/places.json';

type Place = { page: number; section: string; rects: { page: number; rect: [number, number, number, number] }[] };
const PLACES = places as unknown as Record<string, { sizes: [number, number][]; quotes: Record<string, Place> }>;

const now = Math.floor(Date.now() / 1000);
const HOUR = 3600;
const DAY = 24 * HOUR;

// ---------- papers ----------

type Seed = [id: number, label: string, title: string, authors: string[], year: number, venue: string, cites: number, abstract?: string];
const SEEDS: Seed[] = [
  [1, 'Vega-Loren et al. 2023', 'Daily speech and basil growth: a randomized greenhouse trial', ['Inés Vega-Loren', 'Chidi Okoye', 'Marta Brandt'], 2023, 'Journal of Imaginary Botany', 34,
    'We read aloud to basil for ten minutes a day during eight weeks. Plants that were read to grew 11% taller than silent controls, a small but consistent difference. Leaf count did not change. We discuss what a gardener can and cannot conclude from this.'],
  [2, 'Halvorsen y Rey 2021', 'Sound without words: white noise matches speech in tomato seedlings', ['Sunniva Halvorsen', 'Tomás Rey'], 2021, 'Annals of Invented Horticulture', 58,
    'Is there anything special about the human voice? We exposed tomato seedlings to speech, to white noise and to silence. Seedlings exposed to white noise grew as much as those exposed to speech. Sound helped a little; words did not.'],
  [3, 'Quispe et al. 2022', 'No effect of conversation on potted ferns: a preregistered replication', ['Yanira Quispe', 'Oskar Lindahl', 'Pilar Dorado', 'Jun Hasek'], 2022, 'Journal of Imaginary Botany', 21,
    'We repeated the best known speech protocol with 300 potted ferns in five homes. Talking to the ferns for twelve weeks had no measurable effect on height or number of fronds. Owners were convinced otherwise: seven out of ten said that the plants they talked to looked better.'],
  [4, 'Adeyemi et al. 2024', 'People who talk to their plants water them on time: a diary study', ['Folake Adeyemi', 'Bruno Castellar', 'Greta Olin'], 2024, 'Quarterly Review of Made-up Psychology', 12,
    'For six months, 180 people kept a diary of everything they did with their houseplants. Those who talked to their plants missed 40% fewer waterings than those who did not. Once watering was taken into account, talking no longer predicted plant health. The habit seems to work on the gardener.'],
  [5, 'Lindqvist 2020', 'Low-frequency vibration opens bean stomata', ['Alma Lindqvist'], 2020, 'Fictional Plant Physiology', 77,
    'Leaves of bean plants were placed on a vibrating plate. Vibration at 200 Hz, close to the pitch of a human voice, kept stomata open for 20 minutes longer than stillness. The effect disappeared above 1000 Hz. We suggest a mechanism for the growth that others have reported under sound.'],
  [6, 'Moreau e Idris 2018', 'Reading poetry to orchids', ['Camille Moreau', 'Salma Idris'], 2018, 'Proceedings of the Nonexistent Garden Society', 9],
  [7, 'Tanabe et al. 2019', 'Breath is not fertilizer: carbon dioxide from speech near houseplants', ['Rui Tanabe', 'Helen Marsh', 'Iker Solana'], 2019, 'Annals of Invented Horticulture', 40,
    'A popular explanation says that talking feeds plants with carbon dioxide. We measured the air around the leaves while people talked to them. Carbon dioxide returned to its usual level within 90 seconds, too briefly to affect growth. Whatever talking does, it does not work as fertilizer.'],
  [8, 'Ferrer-Bell 2025', 'Do plants listen? A review of thirty years of invented evidence', ['Nora Ferrer-Bell'], 2025, 'Fictional Reviews', 6,
    'We review 41 studies on sound and growth. Small positive effects are common in greenhouses and rare in homes. Studies that compare speech with other sounds find no advantage for speech. We recommend that future trials include a noise group and measure watering.'],
];

const paper = ([id, label, title, authors, year, venue, cites, abstract]: Seed): Paper => ({
  id, label, title, authors, year, venue,
  published: `${year}-04-01`,
  abstract: abstract ?? null,
  tldr: null,
  citation_count: cites,
  doi: `10.5555/perfact-demo.${id}`,
  arxiv_id: null,
  url: null,
  oa_pdf_url: null,
  pub_types: ['JournalArticle'],
  in_library: id <= 5,
  fulltext: String(id) in PLACES,
  pdf_pages: PLACES[id]?.sizes.length ?? null,
  pdf_origin: String(id) in PLACES ? 'open-access' : null,
  links: { direct: null, proxy: null, open_pdf: null },
});
export const papers: Record<number, Paper> = Object.fromEntries(SEEDS.map((s) => [s[0], paper(s)]));
export const pageSizes = (id: number) => PLACES[id]?.sizes ?? [];

/** Una cita, comprobada como hace la aplicación: o está letra a letra en el PDF o el resumen, o esto falla. */
export function quote(id: number, text: string): Quote {
  const place = PLACES[id]?.quotes[text];
  if (place) return { quote: text, source: 'fulltext', page: place.page, section: place.section, chunk_id: id * 100, locator: { page: place.page, rects: place.rects } };
  const at = papers[id]?.abstract?.indexOf(text) ?? -1;
  if (at < 0) throw new Error(`La cita no está en el paper ${id}: ${text}`);
  return { quote: text, source: 'abstract', page: null, section: null, chunk_id: null, locator: { spans: [[at, at + text.length]] } };
}

const Q = {
  taller: quote(1, 'After eight weeks the plants in the speech room were on average 11% taller than those in the silent rooms'),
  leaves: quote(1, 'The number of leaves was the same in the three rooms, so taller plants did not mean a larger harvest.'),
  setup1: quote(1, 'We assigned 240 basil plants at random to three rooms with identical light and automatic watering.'),
  limit1: quote(1, 'We cannot tell whether the plants responded to speech itself or simply to sound at that volume, because we did not include a room with noise.'),
  variety: quote(1, 'We tested a single variety of basil in one greenhouse.'),
  blind: quote(1, 'Height was measured every Monday by two people who did not know which room each plant came from.'),
  end1: quote(1, 'Ten minutes of speech a day made basil slightly taller and no more productive.'),
  noise: quote(2, 'Seedlings in the noise group gained 9.8 cm and those in the speech group gained 9.6 cm, a difference well within measurement error.'),
  setup2: quote(2, 'Three trays of 60 seedlings each received speech, white noise or silence for fifteen minutes a day during five weeks.'),
  vibration: quote(2, 'The plants seem to respond to vibration, not to conversation.'),
  content: quote(2, 'We found no sign that the content of the speech mattered.'),
  short: quote(2, 'Five weeks is a short time, and seedlings are not adult plants.'),
  ferns: quote(3, 'Talking to the ferns for twelve weeks had no measurable effect on height or number of fronds.'),
  setup3: quote(3, 'We repeated the best known speech protocol with 300 potted ferns in five homes.'),
  water: quote(4, 'Those who talked to their plants missed 40% fewer waterings than those who did not.'),
  after: quote(4, 'Once watering was taken into account, talking no longer predicted plant health.'),
  setup4: quote(4, 'For six months, 180 people kept a diary of everything they did with their houseplants.'),
  hertz: quote(5, 'Vibration at 200 Hz, close to the pitch of a human voice, kept stomata open for 20 minutes longer than stillness.'),
  setup5: quote(5, 'Leaves of bean plants were placed on a vibrating plate.'),
  breath: quote(7, 'Carbon dioxide returned to its usual level within 90 seconds, too briefly to affect growth.'),
  setup7: quote(7, 'We measured the air around the leaves while people talked to them.'),
};

// ---------- la pregunta ----------

export const QUESTION = '¿Hablar a las plantas las hace crecer más?';

const ev = (id: string, paper_id: number, q: Quote, claim: string) => ({ ...q, id, paper_id, claim });
const evidence = [
  ev('E1', 1, Q.taller, 'La albahaca a la que se le lee a diario crece un 11 % más.'),
  ev('E2', 1, Q.leaves, 'Las plantas son más altas, pero no tienen más hojas.'),
  ev('E3', 2, Q.noise, 'El ruido blanco produce el mismo crecimiento que la voz.'),
  ev('E4', 2, Q.vibration, 'Las plantas responden a la vibración.'),
  ev('E5', 5, Q.hertz, 'Una vibración parecida a la voz mantiene abiertos los estomas.'),
  ev('E6', 3, Q.ferns, 'En helechos de casa no hay efecto.'),
  ev('E7', 4, Q.water, 'Quien habla a sus plantas se salta menos riegos.'),
  ev('E8', 4, Q.after, 'Contando el riego, hablarles ya no predice su salud.'),
  ev('E9', 1, Q.limit1, 'El ensayo no separa la voz del sonido.'),
];

const YES = true;
const quality = (type: string, type_label: string, from: 'fulltext' | 'abstract', values: (boolean | null)[]): Quality => {
  const labels = [['baselines', 'Compara con otros grupos'], ['trials', 'Informa de repeticiones o estadística'], ['peer_reviewed', 'Publicado con revisión por pares'], ['code', 'Código o datos disponibles'], ['cited', 'Muy citado para su edad']];
  const signals = labels.map(([key, label], i) => ({ key: key!, label: label!, value: values[i] ?? null }));
  return { type, type_label, from, signals, max: signals.length, score: signals.filter((s) => s.value).length };
};
const source = (paper_id: number, relevance: number, stance: Stance, stance_evidence: Quote, setup: Quote, q: Quality, findings: string[], note: string, missing = { importance: 0, what: '' }): PaperSource => ({
  paper_id, relevance, stance, stance_evidence, setup, quality: q, findings, note, missing, source: q.from, discarded: 0, reused: false,
});

export const result: RunResult = {
  question: QUESTION,
  yes_no: true,
  language: 'es',
  plan: { english_question: 'Does talking to plants make them grow more?', queries: ['speech plant growth trial', 'sound vibration plant growth', 'talking to houseplants watering'], language: 'es', yes_no: true },
  short: 'Un poco, y no por lo que les digas: cualquier sonido parecido hace lo mismo, y en casa el efecto casi no se ve.',
  answer: [
    { text: 'En invernadero, la albahaca a la que se le leyó diez minutos al día acabó un 11\u00a0% más alta que la que creció en silencio, aunque con las mismas hojas.', evidence: ['E1', 'E2'], support: 'supported' },
    { text: 'La voz no tiene nada especial: con ruido blanco al mismo volumen, las tomateras crecieron igual.', evidence: ['E3', 'E4'], support: 'supported' },
    { text: 'Una explicación posible es la vibración, que a frecuencias parecidas a las de la voz mantiene abiertos los poros de las hojas más tiempo.', evidence: ['E5'], support: 'partial', support_note: 'El estudio mide los estomas, no el crecimiento.' },
    { text: 'En casas, una réplica con 300 helechos no encontró ninguna diferencia.', evidence: ['E6'], support: 'supported' },
    { text: 'Quien habla a sus plantas se salta un 40\u00a0% menos de riegos, y al tenerlo en cuenta el efecto de hablarles desaparece.', evidence: ['E7', 'E8'], support: 'supported' },
  ],
  evidence: Object.fromEntries(evidence.map((e) => [e.id, e])),
  sources: [
    source(1, 10, 'yes', Q.end1, Q.setup1, quality('other', 'Ensayo aleatorizado', 'fulltext', [YES, YES, YES, false, YES]), ['E1', 'E2', 'E9'], 'Encuentra un crecimiento pequeño y constante con la voz.'),
    source(2, 9, 'mixed', Q.content, Q.setup2, quality('other', 'Experimento', 'fulltext', [YES, YES, YES, null, YES]), ['E3', 'E4'], 'El sonido ayuda; las palabras, no.'),
    source(3, 9, 'no', Q.ferns, Q.setup3, quality('other', 'Réplica', 'abstract', [YES, YES, YES, YES, false]), ['E6'], 'No encuentra efecto en casas.', { importance: 3, what: 'cuánta luz y agua recibió cada helecho' }),
    source(4, 8, 'mixed', Q.after, Q.setup4, quality('other', 'Estudio de diarios', 'abstract', [YES, YES, YES, null, false]), ['E7', 'E8'], 'El efecto pasa por el riego.', { importance: 2, what: 'cómo midieron la salud de las plantas' }),
    source(5, 6, 'yes', Q.hertz, Q.setup5, quality('other', 'Experimento', 'abstract', [YES, null, YES, false, YES]), ['E5'], 'Propone un mecanismo.', { importance: 1, what: 'cuántas hojas midió' }),
    source(7, 5, 'no', Q.breath, Q.setup7, quality('other', 'Medición', 'abstract', [null, YES, YES, null, false]), [], 'Descarta que el aliento abone.'),
  ],
  consensus: { n: 6, counts: { yes: 2, mixed: 2, no: 2, unclear: 0 }, weighted: { yes: 2.6, mixed: 2.2, no: 1.7, unclear: 0 }, verdict: 'mixed', fulltext: 2 },
  discarded_quotes: 2,
  dropped_sentences: 1,
  read_errors: 0,
  unread: [{ paper_id: 6, reason: 'no_text' }],
  mine: [
    { paper_id: 2, why: ['added', 'fulltext'], status: 'cited', sentences: [1], unused: [], note: 'El sonido ayuda; las palabras, no.' },
    { paper_id: 7, why: ['added'], status: 'nothing', sentences: [], unused: [], note: 'Habla del dióxido de carbono del aliento, no del crecimiento.' },
  ],
  searched: { openalex: 46, arxiv: 3, crossref: 18, semantic_scholar: 0, library: 5, notes: [] },
  gaps: [
    { paper_id: 3, impact: 82, reasons: ['Sostiene 1 de las 5 frases de la respuesta, y solo he leído su abstract.', 'Falta por ver: cuánta luz y agua recibió cada helecho.'] },
    { paper_id: 4, impact: 71, reasons: ['Sostiene 1 de las 5 frases de la respuesta, y solo he leído su abstract.', 'Falta por ver: cómo midieron la salud de las plantas.'] },
    { paper_id: 5, impact: 48, reasons: ['Sostiene 1 de las 5 frases de la respuesta, y solo he leído su abstract.'] },
  ],
};
export const collectIds = [1, 2, 3, 4, 5, 6, 7];
export const scores = { 1: 0.94, 2: 0.91, 3: 0.9, 4: 0.83, 5: 0.71, 6: 0.68, 7: 0.62, 8: 0.6 } as Record<number, number>;

export const wanted: Wanted[] = result.gaps.map((g) => ({
  paper_id: g.paper_id, impact: g.impact, paper: papers[g.paper_id]!, questions: [{ id: 1, text: QUESTION, impact: g.impact, reason: g.reasons[0]! }],
}));

// ---------- chat con el paper ----------

const block = (text: string, ...quotes: Quote[]): ChatBlock => ({ text, background: false, unverified: false, quotes });
/** Las tres preguntas que propone la vista, por su primera palabra clave. */
const ANSWERS: Record<number, [RegExp, ChatBlock[]][]> = {
  1: [
    [/contribuci|principal/i, [block('Separa la voz de todo lo que la acompaña: nadie entra en la sala y el riego es automático. Aun así, la albahaca que oye leer crece un 11 % más.', Q.setup1, Q.taller)]],
    [/eval|compara/i, [block('Compara tres salas: voz, altavoz encendido sin sonido y sin altavoz. Quien mide la altura no sabe de qué sala viene cada planta.', Q.setup1, Q.blind)]],
    [/limitaci/i, [block('Reconoce dos importantes: una sola variedad en un solo invernadero, y que falta un grupo con ruido, así que no sabe si es la voz o cualquier sonido.', Q.variety, Q.limit1)]],
  ],
  2: [
    [/contribuci|principal/i, [block('Añade el grupo que faltaba en los estudios anteriores, el de ruido, y encuentra el mismo crecimiento que con la voz.', Q.noise, Q.vibration)]],
    [/eval|compara/i, [block('Tres bandejas de 60 plántulas, con voz, ruido blanco o silencio, quince minutos al día.', Q.setup2)]],
    [/limitaci/i, [block('Son cinco semanas y plántulas: no sabe qué pasa con una tomatera adulta.', Q.short)]],
  ],
};
export const chatAnswer = (id: number, message: string) => ANSWERS[id]?.find(([re]) => re.test(message))?.[1];
export const firstChat: ChatMessage[] = [
  { id: 1, role: 'user', created_at: now - 2 * HOUR, text: '¿Entonces tengo que leerle a mi albahaca?' },
  { id: 2, role: 'assistant', created_at: now - 2 * HOUR, blocks: [block('Si quieres que sea un poco más alta, puede ayudar. Si quieres más pesto, no: el número de hojas fue el mismo.', Q.leaves)] },
];

// ---------- tabla, grafo y alertas ----------

const cell = (value: string | null, q?: Quote): Table['rows'][number]['cells'][string] => ({
  value, quote: q?.quote ?? null, source: q?.source ?? null, status: q ? 'done' : 'not_found', locator: q?.locator ?? null, stale: false, prev_value: null, prev_source: null,
});
export const table: Table = {
  id: 1,
  name: 'Voz, ruido y plantas',
  pending: 0,
  progress: null,
  columns: [
    { id: 1, name: 'Muestra', instruction: 'Cuántas plantas o personas y cómo se repartieron' },
    { id: 2, name: 'Resultado principal', instruction: 'El hallazgo, con su cifra' },
    { id: 3, name: 'Límite', instruction: 'La limitación más seria que reconocen los autores' },
  ],
  rows: [
    { paper: papers[1]!, cells: { 1: cell('240 albahacas en tres salas', Q.setup1), 2: cell('11 % más altas con la voz', Q.taller), 3: cell('No hubo un grupo con ruido', Q.limit1) } },
    { paper: papers[2]!, cells: { 1: cell('180 tomateras en tres bandejas', Q.setup2), 2: cell('Ruido y voz, igual: 9,8 y 9,6 cm', Q.noise), 3: cell('Solo cinco semanas', Q.short) } },
    { paper: papers[3]!, cells: { 1: cell('300 helechos en cinco casas', Q.setup3), 2: cell('Ningún efecto medible', Q.ferns), 3: cell(null) } },
    { paper: papers[4]!, cells: { 1: cell('180 personas durante seis meses', Q.setup4), 2: cell('40 % menos de riegos olvidados', Q.water), 3: cell(null) } },
  ],
};

const EXTRA: Seed[] = [
  [11, 'Okoye 2015', 'Loudspeakers in the greenhouse: a practical guide', ['Chidi Okoye'], 2015, 'Fictional Methods', 120],
  [12, 'Dorado et al. 2016', 'What houseplant owners believe about their plants', ['Pilar Dorado', 'Ana Vries'], 2016, 'Quarterly Review of Made-up Psychology', 88],
  [13, 'Hasek 2014', 'Fern growth in dark corridors', ['Jun Hasek'], 2014, 'Journal of Imaginary Botany', 63],
  [14, 'Olin y Marsh 2017', 'Forgetting to water: a theory', ['Greta Olin', 'Helen Marsh'], 2017, 'Fictional Reviews', 95],
  [15, 'Solana 2024', 'Radio at breakfast and the height of parsley', ['Iker Solana'], 2024, 'Annals of Invented Horticulture', 4],
  [16, 'Castellar 2025', 'Does it matter which novel? A small follow-up', ['Bruno Castellar'], 2025, 'Journal of Imaginary Botany', 2],
];
for (const s of EXTRA) papers[s[0]] = { ...paper(s), in_library: false };
const NEAR: Record<number, [relation: 'seed' | 'reference' | 'citing' | 'both', similarity: number]> = {
  1: ['seed', 1], 2: ['reference', 0.88], 3: ['reference', 0.86], 4: ['citing', 0.7], 5: ['reference', 0.66], 7: ['reference', 0.62], 8: ['citing', 0.79],
  11: ['reference', 0.58], 12: ['reference', 0.5], 13: ['reference', 0.47], 14: ['reference', 0.41], 15: ['citing', 0.72], 16: ['citing', 0.81],
};
export const graph: Graph = {
  seed: 1,
  nodes: Object.entries(NEAR).map(([id, [relation, similarity]]) => ({ ...papers[Number(id)]!, relation, similarity })),
  edges: ([[1, 2, 0.9], [1, 3, 0.85], [1, 8, 0.8], [1, 16, 0.8], [1, 15, 0.6], [2, 5, 0.7], [2, 15, 0.65], [2, 11, 0.5], [3, 13, 0.7], [3, 12, 0.5], [4, 14, 0.8], [4, 12, 0.7], [1, 4, 0.5], [5, 7, 0.5], [7, 14, 0.3], [8, 2, 0.7], [8, 3, 0.6], [1, 11, 0.5]] as const).map(([s, t, weight]) => ({ source: s, target: t, weight })),
  prior: [11, 14, 12],
  derivative: [8, 16, 15],
  counts: { references: 9, citing: 5 },
};

export const alert: Alert = {
  id: 1, query: 'plant growth and sound', created_at: now - 20 * DAY, last_checked: now - 3 * HOUR, last_error: null, unseen: 2,
  hits: [16, 15].map((id, i) => ({ ...papers[id]!, score: 0.9 - i / 10, first_seen: now - (i + 1) * DAY, seen: false })),
};
export const askedAt = now - 5 * HOUR;

// ---------- el texto de ejemplo ----------

export const TITLE = '¿Sirve hablar a las plantas?';
export const THESIS = 'Hablar a las plantas tiene mala fama, pero el gesto no es inútil.';
const S = {
  basil: 'En un invernadero, la albahaca creció más cuando alguien le leía en voz alta cada mañana.',
  noise: 'La voz, eso sí, no tiene nada especial: el ruido blanco consigue lo mismo.',
  water: 'Y quien habla a sus macetas se olvida menos de regarlas.',
  homes: 'En España, el 41 % de los hogares con plantas reconoce que les habla.',
  co2: 'Hay quien dice que el secreto está en el dióxido de carbono del aliento, que las alimenta.',
};
export const TEXT = `${THESIS} ${S.basil} ${S.noise} ${S.water}

${S.homes} ${S.co2}

Habían otras teorías, pero la mayoría preveen efectos tan pequeños que en un salón nadie los notaría. Asi que háblales si te apetece. No obstante la luz importa mucho más mejor que la conversación, y quien sale ganando eres tú, por que te acuerdas de regar.
`;

const wev = (paper_id: number, stance: WEvidence['stance'], q: Quote, note: string, specific: boolean | null = null): WEvidence => ({ paper_id, stance, quote: q.quote, source: q.source, page: q.page, section: q.section, note, checked: true, specific });
const claim = (id: string, text: string, status: Claim['status'], evidence: WEvidence[], more: Partial<Claim> = {}): Claim => {
  const start = TEXT.indexOf(text);
  if (start < 0) throw new Error(`El texto de ejemplo no contiene: ${text}`);
  return { id, kind: id === 'T' ? 'thesis' : 'claim', start, end: start + text.length, text, english: '', evidence, status, citation: null, reused: false, ...more };
};

const DATA: DataEvidence = {
  series: 'IIE/plantas/ES', provider: 'Instituto Inventado de Estadística', dataset: 'Encuesta de macetas', name: 'Hogares con plantas que les hablan · España',
  period: '2025', value: 38, url: 'https://example.org/encuesta-de-macetas', stance: 'contradicts', note: 'El último dato es del 38 %, no del 41 %.', checked: true,
  intext: '(Instituto Inventado de Estadística, 2025)',
  reference: 'Instituto Inventado de Estadística. (2025). Encuesta de macetas [Conjunto de datos]. https://example.org/encuesta-de-macetas',
  ieee: 'Instituto Inventado de Estadística, «Encuesta de macetas», 2025. [En línea]. Disponible en: https://example.org/encuesta-de-macetas',
  bibtex: '@misc{iie2025macetas,\n  author = {{Instituto Inventado de Estadística}},\n  title = {{Encuesta de macetas}},\n  year = {2025}\n}\n',
};

/** «Vega-Loren, I.»: nombre como en APA. */
const apa = (name: string) => name.replace(/^(\S+) (.+)$/, (_, first: string, last: string) => `${last}, ${first[0]}.`);
const join = (names: string[], and: string) => (names.length > 1 ? `${names.slice(0, -1).join(', ')}${and}${names.at(-1)}` : names[0]!);
export function card(p: Paper): PaperCard {
  const last = p.authors.map((a) => a.split(' ').slice(1).join(' '));
  const cite = last.length > 2 ? `${last[0]} et al.` : join(last, ' y ');
  return {
    id: p.id, title: p.title, authors: p.authors, year: p.year, venue: p.venue, doi: p.doi, url: p.url, fulltext: p.fulltext, label: p.label,
    intext: `(${cite}, ${p.year})`,
    reference: `${join(p.authors.map(apa), ', & ')} (${p.year}). ${p.title}. *${p.venue}*. https://doi.org/${p.doi}`,
    ieee: `${join(p.authors.map((a) => a.replace(/^(\S)\S* /, '$1. ')), ' y ')}, «${p.title}», *${p.venue}*, ${p.year}, doi: ${p.doi}`,
  };
}
const cites = (...ids: number[]) => ids.map((id) => card(papers[id]!).intext.slice(1, -1));

export const sources: SourcesResult = {
  language: 'es',
  sentences: 9,
  papers: Object.fromEntries([1, 2, 3, 4, 7].map((id) => [id, card(papers[id]!)])),
  thesis: claim('T', THESIS, 'nuanced', [wev(4, 'nuances', Q.after, 'Lo útil es el riego: descontándolo, hablarles no cambia nada.')]),
  claims: [
    claim('C1', S.basil, 'contested', [
      wev(1, 'supports', Q.taller, 'Es el ensayo de la albahaca: un 11 % más de altura.', true),
      wev(3, 'contradicts', Q.ferns, 'Con helechos y en casas no se repite.'),
    ], { citation: { paper_ids: [1], text: `(${cites(1)[0]})`, both: { paper_ids: [1, 3], text: `(${cites(1)[0]}; pero véase ${cites(3)[0]})` } } }),
    claim('C2', S.noise, 'supported', [wev(2, 'supports', Q.noise, 'Ruido y voz dan el mismo crecimiento.', true)], { citation: { paper_ids: [2], text: `(${cites(2)[0]})` } }),
    claim('C3', S.water, 'supported', [wev(4, 'supports', Q.water, 'Se saltan un 40 % menos de riegos.', true)], { citation: { paper_ids: [4], text: `(${cites(4)[0]})` } }),
    claim('C4', S.homes, 'against', [], { data: [DATA] }),
    claim('C5', S.co2, 'against', [wev(7, 'contradicts', Q.breath, 'El dióxido de carbono se va en minuto y medio.', true)]),
  ],
};

// ---------- lo que en la aplicación hace Claude o un diccionario ----------

/** Faltas de ortografía del texto de ejemplo y otras corrientes: en la aplicación las ve LanguageTool. */
export const TYPOS: Record<string, string> = {
  asi: 'así', tambien: 'también', ademas: 'además', despues: 'después', aqui: 'aquí', alli: 'allí', dia: 'día', dias: 'días', facil: 'fácil', dificil: 'difícil', util: 'útil', ultimo: 'último', ultima: 'última',
  numero: 'número', pagina: 'página', informacion: 'información', situacion: 'situación', educacion: 'educación', investigacion: 'investigación', habia: 'había', tenia: 'tenía', podria: 'podría',
  haiga: 'haya', enserio: 'en serio', apesar: 'a pesar', osea: 'o sea', nesesario: 'necesario', nesecario: 'necesario', exijir: 'exigir', cojer: 'coger', recivir: 'recibir', escrivir: 'escribir', hechar: 'echar', travajo: 'trabajo', deveria: 'debería', atravez: 'a través', travez: 'través',
  teh: 'the', recieve: 'receive', definately: 'definitely', seperate: 'separate', occured: 'occurred', untill: 'until', wich: 'which', becouse: 'because', beleive: 'believe', goverment: 'government', thier: 'their', tommorow: 'tomorrow',
};

/** Lo que encuentra «Revisar a fondo» en el texto de ejemplo. */
export const DEEP = [
  { quote: 'Habían otras teorías', bad: 'Habían', fix: 'Había', title: 'Concordancia', message: '«Haber» para decir que algo existe va siempre en singular: «había otras teorías».', category: 'correctness' },
  { quote: 'por que te acuerdas', bad: 'por que', fix: 'porque', title: 'Porque', message: 'Aquí explica una causa: «porque», junto y sin tilde.', category: 'correctness' },
  { quote: 'eso sí, no tiene nada especial', bad: 'nada especial', fix: 'nada de especial', title: 'Naturalidad', message: 'Las dos formas valen; con «de» suena más natural en España.', category: 'delivery' },
] as const;

/** Reescrituras preparadas: [cómo empieza la frase, y cómo queda con cada tono]. */
export const REWRITES: [RegExp, Record<'plain' | 'short' | 'formal', string>][] = [
  [/Hablar a las plantas tiene mala fama[^.]*\./, { plain: 'Hablar a las plantas suena ridículo, pero sirve de algo.', short: 'Hablar a las plantas sirve de algo.', formal: 'Aunque hablar a las plantas goza de escaso prestigio, la práctica no carece de utilidad.' }],
  [/En un invernadero, la albahaca[^.]*\./, { plain: 'Leerle en voz alta cada mañana hizo crecer más a la albahaca de un invernadero.', short: 'La albahaca crece más si le lees cada mañana.', formal: 'En condiciones de invernadero, la albahaca expuesta a lectura diaria en voz alta alcanzó una altura mayor.' }],
  [/La voz, eso sí[^.]*\./, { plain: 'Con ruido blanco pasa lo mismo, así que el mérito no es de la voz.', short: 'El ruido blanco consigue lo mismo.', formal: 'El efecto no es exclusivo de la voz: el ruido blanco produce resultados equivalentes.' }],
  [/Y quien habla a sus macetas[^.]*\./, { plain: 'Además, quien les habla se acuerda más de regarlas.', short: 'Y quien les habla riega más.', formal: 'Asimismo, quienes hablan a sus plantas omiten menos riegos.' }],
  [/Había[n]? otras teorías[^.]*\./, { plain: 'Hay más teorías, pero casi todas prevén efectos que en un salón nadie notaría.', short: 'Las demás teorías prevén efectos inapreciables.', formal: 'Existen otras hipótesis, si bien la mayoría prevé efectos inapreciables en un entorno doméstico.' }],
  [/As[ií] que háblales[^.]*\./, { plain: 'Háblales si te apetece.', short: 'Háblales, si quieres.', formal: 'Nada desaconseja, por tanto, mantener la costumbre.' }],
  [/No obstante,? la luz[^.]*\./, { plain: 'La luz les importa mucho más que la conversación; quien sale ganando eres tú, porque te acuerdas de regar.', short: 'La luz importa más, y tú te acuerdas de regar.', formal: 'No obstante, la luz resulta más determinante que la conversación, cuyo principal beneficio es la regularidad del riego.' }],
];

export const SYNONYMS: Record<string, string[][]> = {
  gesto: [['ademán', 'movimiento', 'seña'], ['acción', 'detalle', 'costumbre']],
  fama: [['reputación', 'nombre', 'prestigio'], ['popularidad', 'renombre']],
  inútil: [['inservible', 'ineficaz', 'vano'], ['torpe', 'incapaz']],
  secreto: [['misterio', 'clave', 'enigma'], ['oculto', 'reservado']],
  creció: [['aumentó', 'se desarrolló', 'subió']],
  efectos: [['consecuencias', 'resultados', 'frutos'], ['impresiones', 'sensaciones']],
  teorías: [['hipótesis', 'suposiciones', 'conjeturas'], ['doctrinas', 'sistemas']],
  pequeños: [['reducidos', 'mínimos', 'escasos'], ['menudos', 'chicos']],
  especial: [['particular', 'singular', 'distinto'], ['específico', 'adecuado']],
  conversación: [['charla', 'diálogo', 'coloquio']],
  salón: [['sala', 'cuarto de estar', 'estancia']],
  luz: [['claridad', 'iluminación', 'resplandor']],
};
