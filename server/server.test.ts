import { describe, expect, it } from 'vitest';
import { locateFindings, parseFindings } from './deepcheck';
import { buildPrompt } from './rewrite';
import { LOOPBACK } from './research';
import { classify, isNoise, type LtMatch } from './rules';

const match = (id: string, category: string, issueType: string, replacements: string[] = ['x']): LtMatch => ({
  message: '',
  offset: 0,
  length: 0,
  replacements: replacements.map((value) => ({ value })),
  rule: { id, description: '', issueType, category: { id: category, name: '' } },
});
const spelling = (reps?: string[]) => match('MORFOLOGIK_RULE_ES', 'TYPOS', 'misspelling', reps);

/** ¿Se descarta el aviso sobre `word` dentro de `para`? */
function noise(m: LtMatch, para: string, word: string) {
  const offset = para.indexOf(word);
  return isNoise({ ...m, offset, length: word.length }, word, para, offset, 'es');
}

describe('isNoise', () => {
  it('deja pasar las faltas normales', () => {
    expect(noise(spelling(), 'La reunion es mañana.', 'reunion')).toBe(false);
    expect(noise(match('HABER_AVER', 'MISSPELLING', 'misspelling'), 'Haber si vienes.', 'Haber si')).toBe(false);
  });
  it('no parte una sigla para «corregirla» junto a la palabra de al lado', () => {
    expect(noise(spelling(['PI Des']), 'El control PID es muy usado.', 'PID es')).toBe(true);
    expect(noise(spelling(), 'El control PID es muy usado.', 'PID')).toBe(true);
  });
  it('descarta tipografía de imprenta y signos sin pareja', () => {
    expect(noise(match('EN_QUOTES', 'TYPOGRAPHY', 'typographical'), 'He said "hi".', '"')).toBe(true);
    expect(noise(match('EN_UNPAIRED_BRACKETS', 'PUNCTUATION', 'typographical'), 'Great :)', ')')).toBe(true);
  });
  it('no marca URLs, correos, código, menciones ni rutas', () => {
    expect(noise(spelling(), 'Mira https://ejemplo.com/docs/instalacion antes.', 'instalacion')).toBe(true);
    expect(noise(spelling(), 'Escribe a soporte@midominio.es hoy.', 'midominio')).toBe(true);
    expect(noise(spelling(), 'Ejecuta `npm run verificar` y espera.', 'verificar')).toBe(true);
    expect(noise(spelling(), 'Gracias @lukas por el aviso.', 'lukas')).toBe(true);
    expect(noise(spelling(), 'Está en src/componentes/Boton.tsx ahora.', 'componentes')).toBe(true);
  });
  it('no marca términos técnicos, identificadores ni siglas', () => {
    expect(noise(spelling(), 'El deploy del frontend falló.', 'deploy')).toBe(true);
    expect(noise(spelling(), 'Llama a useEffect dentro.', 'useEffect')).toBe(true);
    expect(noise(spelling(), 'Usa la variable max_speed aquí.', 'max_speed')).toBe(true);
    expect(noise(spelling(), 'El protocolo MQTT es ligero.', 'MQTT')).toBe(true);
  });
  it('descarta la falta sin ninguna sugerencia (nombres propios, otro idioma)', () => {
    expect(noise(spelling([]), 'Hablé con Siobhan ayer.', 'Siobhan')).toBe(true);
  });
  it('en listas y títulos no exige mayúscula inicial', () => {
    const upper = match('UPPERCASE_SENTENCE_START', 'CASING', 'typographical');
    expect(noise(upper, '- comprar pan', 'comprar')).toBe(true);
    expect(noise(upper, 'comprar pan es fácil.', 'comprar')).toBe(false);
  });
});

describe('classify', () => {
  it('agrupa en las cuatro categorías con rótulo en español', () => {
    expect(classify(spelling(), 'es')).toEqual({ category: 'correctness', title: 'Ortografía' });
    expect(classify(match('ESTA_TILDE', 'DIACRITICS', 'misspelling'), 'es').title).toBe('Tilde');
    expect(classify(match('DEQUEISMO', 'GRAMMAR', 'grammar'), 'es')).toEqual({ category: 'correctness', title: 'Gramática' });
    expect(classify(match('THERE_THEIR', 'CONFUSED_WORDS', 'misspelling'), 'en').title).toBe('Palabra confundida');
    expect(classify(match('IN_ORDER_TO', 'REDUNDANCY', 'style'), 'en').category).toBe('clarity');
    expect(classify(match('ENGLISH_WORD_REPEAT_RULE', 'MISC', 'duplication'), 'en')).toEqual({ category: 'correctness', title: 'Palabra repetida' });
    expect(classify(match('X', 'COLLOQUIALISMS', 'register'), 'en').category).toBe('delivery');
  });
});

describe('revisión a fondo', () => {
  const text = 'I think that everybody read it. Actually I work here since 2019. Everybody read the news.';

  it('lee JSON Lines e ignora lo demás', () => {
    const out = [
      'Here are the findings:',
      '{"quote":"everybody read it","fix":"everybody reads it","type":"grammar","why":"Concordancia."}',
      '```',
      '{"quote":"igual","fix":"igual","type":"grammar","why":"sin cambio"}',
      '{roto',
      'NONE',
    ].join('\n');
    expect(parseFindings(out)).toEqual([
      { quote: 'everybody read it', fix: 'everybody reads it', type: 'grammar', why: 'Concordancia.' },
    ]);
  });

  it('sitúa cada hallazgo en la palabra que cambia, con el desplazamiento del trozo', () => {
    const issues = locateFindings(
      text,
      [
        { quote: 'everybody read it', fix: 'everybody reads it', type: 'grammar', why: 'Concordancia.' },
        { quote: 'I work here since', fix: 'I have worked here since', type: 'grammar', why: 'Tiempo verbal.' },
      ],
      100,
      'en',
    );
    expect(issues.map((i) => [text.slice(i.offset - 100, i.offset - 100 + i.length), i.replacements[0]])).toEqual([
      ['read', 'reads'],
      ['work', 'have worked'],
    ]);
    expect(issues[0]).toMatchObject({ source: 'ai', category: 'correctness', title: 'Gramática', message: 'Concordancia.' });
  });

  it('descarta las citas que no están en el texto y no reutiliza un tramo', () => {
    const issues = locateFindings(
      text,
      [
        { quote: 'no aparece', fix: 'x', type: 'grammar', why: '' },
        { quote: 'Everybody read', fix: 'Everybody reads', type: 'grammar', why: '' },
        { quote: 'Everybody read', fix: 'Everyone reads', type: 'grammar', why: '' },
      ],
      0,
      'en',
    );
    expect(issues.length).toBe(1);
    expect(text.slice(issues[0]!.offset, issues[0]!.offset + issues[0]!.length)).toBe('read');
    expect(issues[0]!.offset).toBe(text.lastIndexOf('read'));
  });
});

describe('prompt de reescritura', () => {
  it('incluye la instrucción, el texto y el contexto recortado', () => {
    const p = buildPrompt({ text: 'Hola mundo', tone: 'formal', before: 'a'.repeat(5000), after: 'Después.' });
    expect(p).toContain('<text>\nHola mundo\n</text>');
    expect(p).toContain('formal');
    expect(p).toContain('<context_after>\nDespués.');
    expect(p.length).toBeLessThan(2500);
  });
  it('traduce al otro idioma y pasa la instrucción libre y las versiones rechazadas', () => {
    expect(buildPrompt({ text: 'El informe está listo para la reunión', tone: 'translate' })).toContain('English');
    expect(buildPrompt({ text: 'The report is ready for the meeting', tone: 'translate' })).toContain('Spanish');
    const p = buildPrompt({ text: 'Hola', tone: 'custom', instruction: 'más directo', avoid: ['Buenas'] });
    expect(p).toContain('más directo');
    expect(p).toContain('<rejected>\nBuenas\n</rejected>');
  });
});

describe('LOOPBACK', () => {
  it('solo reconoce los nombres de este ordenador (frena el DNS rebinding)', () => {
    for (const h of ['127.0.0.1:8787', 'localhost:5173', 'LOCALHOST', '[::1]:8787']) expect(LOOPBACK.test(h)).toBe(true);
    for (const h of ['evil.example:8787', '127.0.0.1.evil.example', 'localhost.evil.example', '']) expect(LOOPBACK.test(h)).toBe(false);
  });
});
