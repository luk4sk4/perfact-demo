import { describe, expect, it } from 'vitest';
import { customMatches } from './custom';
import { detectLang, splitParagraphs } from '../shared/text';

const ids = (text: string, lang: 'en' | 'es') => customMatches(text, lang).map((m) => m.ruleId);
const fix = (text: string, lang: 'en' | 'es') => {
  const m = customMatches(text, lang)[0];
  return m ? text.slice(0, m.offset) + m.replacements[0] + text.slice(m.offset + m.length) : text;
};

describe('reglas propias: español', () => {
  it.each([
    ['Voy a subir arriba a por las llaves.', 'Voy a subir a por las llaves.'],
    ['Este plan es más mejor que el otro.', 'Este plan es mejor que el otro.'],
    ['Pásame la sal, porfavor.', 'Pásame la sal, por favor.'],
    ['Hay que preveer los retrasos.', 'Hay que prever los retrasos.'],
    ['Nadie preveyó el fallo.', 'Nadie previó el fallo.'],
  ])('corrige «%s»', (bad, good) => {
    expect(fix(bad, 'es')).toBe(good);
  });

  it('no avisa en frases correctas', () => {
    for (const ok of [
      'Subimos a la azotea y bajamos por la escalera.',
      'Es mucho mejor de lo que esperaba.',
      'Hay ahí un problema que no vemos, por favor revísalo.',
      'El lunes 3 de marzo salimos a las ocho.',
    ]) expect(ids(ok, 'es'), ok).toEqual([]);
  });
});

describe('reglas propias: inglés', () => {
  it.each([
    ['I think their going to be late.', "I think they're going to be late."],
    ['I have 25 years.', 'I am 25 years old.'],
    ['The news are bad today.', 'The news is bad today.'],
    ['It depends of the weather.', 'It depends on the weather.'],
  ])('corrige «%s»', (bad, good) => {
    expect(fix(bad, 'en')).toBe(good);
  });

  it('no avisa en frases correctas', () => {
    for (const ok of [
      "They're going to their house over there.",
      'I have 25 years of experience in the field.',
      'The news is good, and it depends on you.',
      'One of the students is absent today.',
      "The company's results and the 1990s were different.",
    ]) expect(ids(ok, 'en'), ok).toEqual([]);
  });

  it('las reglas de un idioma no saltan en el otro', () => {
    expect(ids('I think their going to be late.', 'es')).toEqual([]);
    expect(ids('Voy a subir arriba.', 'en')).toEqual([]);
  });
});

describe('modo exigente', () => {
  const long =
    'La reunión que se celebró el lunes y a la que asistieron todos los miembros del equipo que habían estado trabajando en el proyecto desde principios de año cuando el presupuesto fue aprobado por la junta duró muchísimo tiempo y nadie quedó contento.';

  it('solo avisa de estilo si se pide', () => {
    expect(ids('A día de hoy no hay datos. ' + long, 'es')).toEqual([]);
    expect(customMatches('A día de hoy no hay datos. ' + long, 'es', true).map((m) => m.ruleId).sort()).toEqual([
      'PERFACT_ES_MULETILLA',
      'PERFACT_FRASE_LARGA',
    ]);
  });

  it('la frase larga se marca entera y sin arreglo automático', () => {
    const text = 'Vale. ' + long;
    const m = customMatches(text, 'es', true).find((x) => x.ruleId === 'PERFACT_FRASE_LARGA')!;
    expect(text.slice(m.offset, m.offset + m.length)).toBe(long);
    expect(m.replacements).toEqual([]);
  });

  it('quita relleno en inglés', () => {
    const m = customMatches('It was really very good and each and every test passed.', 'en', true);
    expect(m.map((x) => x.replacements[0])).toEqual(['very', 'every']);
  });
});

describe('detección de idioma', () => {
  it('distingue frases cortas', () => {
    expect(detectLang('Thanks for the update, see you tomorrow')).toBe('en');
    expect(detectLang('Gracias por avisar, nos vemos mañana')).toBe('es');
  });

  it('no decide con nombres propios o cifras', () => {
    expect(detectLang('Daniel Harris')).toBeNull();
    expect(detectLang('OK 123')).toBeNull();
  });

  it('una firma hereda el idioma del texto que la rodea', () => {
    const text = 'Thanks for your help with the report this week.\nDaniel Harris';
    expect(splitParagraphs(text, null).map((p) => p.lang)).toEqual(['en', 'en']);
  });
});

describe('huecos con ##', () => {
  const gaps = (text: string) => customMatches(text, 'es').filter((m) => m.ruleId === 'PERFACT_HUECO');
  it('marca ## suelto y ##nota##, con la nota en el mensaje', () => {
    expect(gaps('Las ventas crecieron un ## en 2025.').map((m) => m.offset)).toEqual([24]);
    expect(gaps('Un ## en 2025 y ## en 2026.')).toHaveLength(2);
    const [g] = gaps('El robot pesa ##mirar la ficha## kilos.');
    expect(g!.length).toBe('##mirar la ficha##'.length);
    expect(g!.message).toContain('mirar la ficha');
    expect(gaps('##')).toHaveLength(1);
    expect(gaps('Introducción ##')).toHaveLength(1);
  });
  it('no confunde títulos de markdown, #etiquetas ni ###', () => {
    for (const ok of ['## Instalación', '  ## Resultados del ensayo', 'Uso #ideas y #c en el texto.', 'C# es un lenguaje.', '### Nivel tres'])
      expect(gaps(ok), ok).toEqual([]);
  });
  it('sale también en inglés', () => {
    expect(customMatches('Revenue grew by ## last year.', 'en').map((m) => m.ruleId)).toContain('PERFACT_HUECO');
  });
});

describe('repeticiones', () => {
  const reps = (text: string, lang: 'en' | 'es' = 'es') => customMatches(text, lang).filter((m) => m.ruleId === 'PERFACT_REPETICION').map((m) => text.slice(m.offset, m.offset + m.length));
  it('avisa en la segunda aparición, también de la misma raíz', () => {
    expect(reps('El proyecto avanza rápido y el proyecto ya tiene usuarios.')).toEqual(['proyecto']);
    expect(reps('Hay que realizar pruebas; las pruebas realizadas salieron bien.')).toEqual(['pruebas', 'realizadas']);
    expect(reps('The results look good and the results are stable.', 'en')).toEqual(['results']);
  });
  it('no avisa lejos, en palabras cortas, nombres propios ni enlaces', () => {
    for (const ok of [
      'Fuimos a casa y luego a casa de Ana.',
      'PERFACT corrige textos. PERFACT también reescribe.',
      'Entre todos lo hicimos, entre todos lo arreglamos.',
      'La comunicación de la comunidad fue buena.',
      'El informe dice que la información está incompleta.',
    ]) expect(reps(ok), ok).toEqual([]);
    const mid = 'El sensor mide la distancia y luego otro módulo compara el valor con el sensor.';
    expect(reps(mid)).toEqual([]);
    expect(customMatches(mid, 'es', true).filter((m) => m.ruleId === 'PERFACT_REPETICION')).toHaveLength(1);
    const far = `El proyecto ${'tiene una parte que va bien y '.repeat(4)}el proyecto sigue.`;
    expect(customMatches(far, 'es', true).filter((m) => m.ruleId === 'PERFACT_REPETICION')).toEqual([]);
  });
});

describe('puntuación', () => {
  it.each([
    ['No obstante seguimos con el plan.', 'No obstante, seguimos con el plan.', 'es'],
    ['Llegamos tarde. Es decir no hubo tiempo.', 'Llegamos tarde. Es decir, no hubo tiempo.', 'es'],
    ['Pienso que, es demasiado tarde.', 'Pienso que es demasiado tarde.', 'es'],
    ['For example the robot moves alone.', 'For example, the robot moves alone.', 'en'],
    ['I said, that it was late.', 'I said that it was late.', 'en'],
  ] as const)('corrige «%s»', (bad, good, lang) => {
    expect(fix(bad, lang)).toBe(good);
  });
  it('no avisa en usos correctos', () => {
    for (const [ok, lang] of [
      ['Además de eso, trajo el informe.', 'es'],
      ['Por tanto tiempo esperamos que ya no importa.', 'es'],
      ['Creo que, sin duda, es la mejor opción.', 'es'],
      ['Me dijo que, si llovía, no vendría.', 'es'],
      ['Es decir, no hubo tiempo.', 'es'],
      ['Su ejemplo, por ejemplo mío, no vale.', 'es'],
      ['In fact, it works.', 'en'],
      ['I think, as you said, that it works.', 'en'],
      ['The idea that we found was good.', 'en'],
    ] as const)
      expect(customMatches(ok, lang).filter((m) => m.title === 'Puntuación'), ok).toEqual([]);
  });
});
