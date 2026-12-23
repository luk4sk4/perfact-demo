// Qué avisos de LanguageTool se enseñan y cómo. Dos decisiones por aviso:
//   isNoise  → ¿es un falso aviso típico? (se descarta)
//   classify → ¿en qué categoría va y con qué rótulo en español?
// Las listas salen de medir con el banco de pruebas de eval/ (npm run eval).

import type { Category, Lang } from '../shared/types';

export interface LtMatch {
  message: string;
  shortMessage?: string;
  offset: number;
  length: number;
  replacements: { value: string }[];
  rule: {
    id: string;
    description: string;
    issueType: string;
    urls?: { value: string }[];
    category: { id: string; name: string };
  };
}

/**
 * Reglas que en un corrector de uso diario molestan más de lo que ayudan: tipografía
 * "de imprenta" (comillas curvas, rayas, puntos suspensivos), signos sin pareja (saltan
 * con emoticonos, markdown y listas) y opiniones de estilo sin un arreglo claro.
 */
const NOISY_RULES = new Set([
  // comillas, rayas y símbolos tipográficos
  'EN_QUOTES', 'ES_QUOTES', 'TYPOGRAPHICAL_APOSTROPHE', 'DASH_RULE', 'EN_DASH_RULE', 'ES_DASH_RULE', 'GUION_LARGO',
  'ELLIPSIS', 'PUNTOS_SUSPENSIVOS', 'MULTIPLICATION_SIGN', 'ARROWS', 'COPYRIGHT', 'PLUS_MINUS', 'TRADEMARK',
  'NON_STANDARD_COMMA', 'NON_STANDARD_QUESTION_MARK', 'APOS_AR', 'CURRENCY', 'NUMEROS_MILLARES',
  // signos sin pareja
  'EN_UNPAIRED_BRACKETS', 'EN_UNPAIRED_QUOTES', 'ES_UNPAIRED_BRACKETS', 'UNPAIRED_BRACKETS',
  // estilo sin arreglo claro
  'CAFE_DIACRITIC', 'COMILLAS_TIPOGRAFICAS',
  // En inglés británico «organise» y «realise» son la grafía corriente; la de Oxford (-ize) es una preferencia.
  'OXFORD_SPELLING_Z_NOT_S',
  'ENGLISH_WORD_REPEAT_BEGINNING_RULE', 'SPANISH_WORD_REPEAT_BEGINNING_RULE', 'SENTENCE_FRAGMENT',
]);

/** Términos habituales al escribir sobre tecnología, estudios y trabajo que ningún diccionario trae. */
export const KNOWN_WORDS = new Set(
  `api apis app apps backend frontend fullstack deploy deploys devops dev github gitlab git npm npx node nodejs
  javascript typescript react astro vite vue svelte nextjs python html css json yaml sql nosql http https url urls
  wifi online offline email emails e-mail web blog blogs post posts podcast podcasts newsletter link links
  software hardware firmware plugin plugins framework frameworks script scripts bug bugs debug commit commits
  merge branch pull push repo repos readme frontal login logout feedback marketing startup startups
  meeting meetings sprint sprints backlog roadmap dashboard dashboards mockup mockups prompt prompts chatbot
  ia llm llms gpt claude chatgpt ok okay vs etc docker kubernetes linux macos windows android ios
  arduino raspberry ros lidar pid pwm gpio uart spi i2c usb cpu gpu ram ssd
  pdf docx csv png jpg svg mp3 mp4 zoom slack discord notion figma whatsapp telegram instagram tiktok linkedin
  youtube google gmail tfg tfm erasmus`.split(/\s+/),
);

const URL_OR_CODE = /(?:https?:\/\/|www\.)\S+|\S+@\S+\.\S+|`[^`\n]*`|(?:^|\s)[@#][\p{L}\p{N}_-]+|\S*[\\/]\S*\.\w{1,5}\b/gu;

/** ¿Cae el tramo dentro de una URL, un correo, `código`, una @mención, un #hashtag o una ruta? */
export function insideLiteral(para: string, offset: number, length: number): boolean {
  URL_OR_CODE.lastIndex = 0;
  for (let m; (m = URL_OR_CODE.exec(para)); ) {
    if (offset < m.index + m[0].length && m.index < offset + length) return true;
    if (m.index > offset + length) break;
  }
  return false;
}

export function isNoise(m: LtMatch, word: string, para: string, offset: number, _lang: Lang): boolean {
  const id = m.rule.id;
  if (NOISY_RULES.has(id)) return true;
  if (insideLiteral(para, offset, m.length)) return true;

  if (m.rule.issueType === 'misspelling' && /MORFOLOGIK|SPELLER|HUNSPELL/.test(id)) {
    if (KNOWN_WORDS.has(word.toLowerCase())) return true;
    // Identificadores y siglas: camelCase, snake_case, con cifras o todo mayúsculas.
    // El aviso puede abarcar dos palabras («PID es» → «PI Des»): basta con que una sea sigla.
    const acronym = (w: string) => w.length >= 2 && w.length <= 6 && /\p{Lu}/u.test(w) && w === w.toUpperCase();
    if (/\p{Ll}\p{Lu}/u.test(word) || /[\d_]/.test(word) || word.split(/\s+/).some(acronym)) return true;
    // Sin sugerencias, el aviso no ayuda: suele ser un nombre propio o una palabra de otro idioma.
    if (m.replacements.length === 0) return true;
  }

  // Líneas de lista, títulos de markdown y tablas: mayúsculas, espacios y puntuación no siguen la prosa.
  const structural = /^\s*(?:[-*+•–—]|\d+[.)]|#{1,6}|>|\|)\s/.test(para);
  if (structural && /UPPERCASE_SENTENCE_START|WHITESPACE|PUNCTUATION_PARAGRAPH_END|COMMA_PARENTHESIS/.test(id)) return true;
  // El espacio doble tras el marcador o en tablas no es un error; los de markdown tampoco.
  if (/[*_~|]/.test(word) && m.rule.issueType !== 'misspelling') return true;

  return false;
}

interface Kind {
  category: Category;
  title: string;
}

const kind = (category: Category, title: string): Kind => ({ category, title });

/** Traduce la regla de LanguageTool a una de nuestras cuatro categorías y a un rótulo corto. */
export function classify(m: Pick<LtMatch, 'rule'>, _lang: Lang): Kind {
  const cat = m.rule.category.id.toUpperCase();
  const id = m.rule.id;
  const type = m.rule.issueType;

  if (/REPETITION/.test(cat) || /WORD_REPEAT_RULE|SAME_WORD|WORD_REPEAT_BEGINNING/.test(id))
    return /^(ENGLISH|SPANISH)_WORD_REPEAT_RULE$/.test(id) ? kind('correctness', 'Palabra repetida') : kind('engagement', 'Repetición');
  if (cat === 'TYPOS' || cat === 'MISSPELLING' || /MORFOLOGIK|SPELLER/.test(id)) return kind('correctness', 'Ortografía');
  if (cat === 'DIACRITICS' || /TILDE|DIACRITIC/.test(id)) return kind('correctness', 'Tilde');
  if (cat === 'CONFUSED_WORDS' || cat === 'CONFUSIONS') return kind('correctness', 'Palabra confundida');
  if (cat === 'FALSE_FRIENDS') return kind('correctness', 'Falso amigo');
  if (cat === 'CASING') return kind('correctness', 'Mayúsculas');
  if (cat === 'PUNCTUATION') return kind('correctness', 'Puntuación');
  if (cat === 'COMPOUNDING') return kind('correctness', 'Palabra compuesta');
  if (cat === 'TYPOGRAPHY') return type === 'whitespace' ? kind('correctness', 'Espacios') : kind('delivery', 'Tipografía');
  if (cat === 'REDUNDANCY' || cat === 'REDUNDANCIES') return kind('clarity', 'Redundancia');
  if (cat === 'PLAIN_ENGLISH' || /WORDINESS/.test(cat)) return kind('clarity', 'Más sencillo');
  if (/COLLOQUIAL|REGISTER|FORMAL|REGIONALISMS/.test(cat) || type === 'register') return kind('delivery', 'Registro');
  if (cat === 'GENDER_NEUTRALITY') return kind('delivery', 'Lenguaje inclusivo');
  if (cat === 'SEMANTICS') return kind('correctness', 'Sentido');
  if (cat === 'STYLE' || type === 'style') return kind('clarity', 'Estilo');
  if (type === 'misspelling') return kind('correctness', 'Ortografía');
  if (type === 'whitespace') return kind('correctness', 'Espacios');
  return kind('correctness', 'Gramática');
}
