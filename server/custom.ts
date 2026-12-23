// Reglas propias del corrector de PERFACT: errores frecuentes que LanguageTool deja pasar y que se
// pueden reconocer con un patrón sin riesgo de falso aviso (medido con `npm run eval`).
// Muchas son fallos típicos de un hispanohablante escribiendo en inglés. Son instantáneas
// y no gastan cuota; lo que necesita entender la frase queda para la revisión a fondo.

import type { Category, Lang } from '../shared/types';

export interface CustomMatch {
  offset: number;
  length: number;
  ruleId: string;
  title: string;
  category: Category;
  message: string;
  replacements: string[];
  issueType: string;
}

interface Rule {
  id: string;
  lang: Lang;
  /** Con flags `giu`. El aviso cubre el grupo `bad` si existe; si no, toda la coincidencia. */
  re: RegExp;
  title: string;
  category?: Category;
  message: string;
  /** Solo con el modo exigente: estilo para textos formales, no errores. */
  picky?: boolean;
  /** Sustituciones para el tramo marcado. Devuelve [] si en este contexto no es un error. */
  fix: (bad: string, m: RegExpExecArray) => string[];
}

/** Conserva la mayúscula inicial del original en el arreglo. */
function likeCase(original: string, fixed: string): string {
  return /^\p{Lu}/u.test(original) ? fixed.charAt(0).toUpperCase() + fixed.slice(1) : fixed;
}
const same = (fixed: string) => (bad: string) => [likeCase(bad, fixed)];

const DAYS = 'lunes|martes|miércoles|jueves|viernes|sábado|domingo';
const MONTHS = 'enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre';
const cap = (alternatives: string) =>
  alternatives
    .split('|')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join('|');
const NUM = String.raw`\d{1,3}|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[- ](?:one|two|three|four|five|six|seven|eight|nine))?|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen`;
// Verbos corrientes cuya forma base tras «everybody», «nobody»… es un error de concordancia.
const BASE_VERBS = 'know|read|want|need|like|love|think|say|go|agree|understand|believe|make|use|work|live|feel|see|take|come|get|look|seem|have|do|are|were|hate|prefer|try|talk|speak|remember|expect|deserve|make';
const THIRD: Record<string, string> = { have: 'has', do: 'does', are: 'is', were: 'was', go: 'goes', try: 'tries' };
const third = (v: string) => THIRD[v.toLowerCase()] ?? (/(s|sh|ch|x|z)$/i.test(v) ? `${v}es` : `${v}s`);

const RULES: Rule[] = [
  // ---------- español ----------
  {
    id: 'PERFACT_ES_IMPERATIVO_AROS',
    lang: 'es',
    re: /(?<![\p{L}])(?<bad>(?:call|sent|levant|lav|acerc|calm|prepar|qued|anim|mir|fij|apunt|relaj|dej|cuid|apart|acost|despert|pon|ven)(?:aros|eros|iros))(?![\p{L}])/giu,
    title: 'Imperativo',
    message: 'El imperativo de vosotros con «os» pierde la «d» y no lleva «r»: «callaos», «sentaos».',
    fix: (bad) => (/^iros$/i.test(bad) ? [] : [bad.replace(/([aei])ros$/i, (_, v: string) => (v.toLowerCase() === 'i' ? 'íos' : `${v}os`))]),
  },
  {
    id: 'PERFACT_ES_PLEONASMO',
    lang: 'es',
    re: /(?<![\p{L}])(?<bad>(?<verb>sub\p{L}+|baj\p{L}+|sal\p{L}+|entr\p{L}+|volv\p{L}+|vuelv\p{L}+) (?<extra>arriba|abajo|afuera|adentro|a repetir))(?![\p{L}])/giu,
    title: 'Redundancia',
    category: 'clarity',
    message: 'La segunda parte repite lo que ya dice el verbo.',
    fix: (bad, m) => {
      const verb = m.groups!.verb!.toLowerCase();
      const extra = m.groups!.extra!.toLowerCase();
      const pairs: [string, string][] = [['sub', 'arriba'], ['baj', 'abajo'], ['sal', 'afuera'], ['entr', 'adentro'], ['volv', 'a repetir'], ['vuelv', 'a repetir']];
      if (!pairs.some(([v, e]) => verb.startsWith(v) && extra === e)) return [];
      if (extra === 'a repetir') return [bad.replace(/^\p{L}+ a /u, '').replace(/^r/, bad.startsWith('V') ? 'R' : 'r')];
      return [m.groups!.verb!];
    },
  },
  {
    id: 'PERFACT_ES_MAS_MEJOR',
    lang: 'es',
    re: /(?<![\p{L}])(?<bad>m[aá]s (?<adj>mejor|peor|mayor|menor)(?:es)?)(?![\p{L}])/giu,
    title: 'Comparativo',
    message: '«Mejor», «peor», «mayor» y «menor» ya son comparativos: no llevan «más».',
    fix: (bad) => [likeCase(bad, bad.replace(/^m[aá]s /i, ''))],
  },
  {
    id: 'PERFACT_ES_JUNTAS',
    lang: 'es',
    re: /(?<![\p{L}])(?<bad>porfavor|asique|osea|aveces|enserio|derrepente|talvez|almenos|amenudo|enrealidad|nose|deacuerdo|sinembargo|porsupuesto)(?![\p{L}])/giu,
    title: 'Palabras pegadas',
    message: 'Se escribe separado.',
    fix: (bad) => {
      const map: Record<string, string> = {
        porfavor: 'por favor', asique: 'así que', osea: 'o sea', aveces: 'a veces', enserio: 'en serio', derrepente: 'de repente',
        talvez: 'tal vez', almenos: 'al menos', amenudo: 'a menudo', enrealidad: 'en realidad', nose: 'no sé', deacuerdo: 'de acuerdo',
        sinembargo: 'sin embargo', porsupuesto: 'por supuesto',
      };
      return [likeCase(bad, map[bad.toLowerCase()]!)];
    },
  },
  {
    id: 'PERFACT_ES_MAYUSCULA_FECHA',
    lang: 'es',
    // Tras «el», «de», «en»… para no tocar nombres propios (Julio, Abril, Domingo) ni inicios de frase.
    re: new RegExp(String.raw`(?<=(?<![\p{L}])(?:el|los|del|al|de|en|cada|este|ese|pr[oó]ximo|pasado|hasta|desde|\d{1,2}) )(?<bad>${cap(DAYS)}|${cap(MONTHS)})(?![\p{L}])(?! \p{Lu})`, 'gu'),
    title: 'Mayúsculas',
    message: 'Los días de la semana y los meses se escriben con minúscula.',
    fix: (bad) => [bad.toLowerCase()],
  },
  {
    id: 'PERFACT_ES_A_NIVEL_DE',
    lang: 'es',
    re: /(?<![\p{L}])(?<bad>a nivel de)(?= (?:precio|coste|costes|calidad|diseño|rendimiento|usuario|empresa|trabajo|organización|comunicación|contenido|seguridad|imagen|ventas|marketing|equipo)(?![\p{L}]))/giu,
    title: 'Muletilla',
    category: 'clarity',
    message: '«A nivel de» solo es correcto cuando hay niveles o alturas reales. Mejor «en cuanto a».',
    fix: same('en cuanto a'),
  },
  {
    id: 'PERFACT_ES_NESECITAR',
    lang: 'es',
    re: /(?<![\p{L}])(?<bad>nesecit\p{L}+|nesesit\p{L}+|necesit\p{L}*ci\p{L}*)(?![\p{L}])/giu,
    title: 'Ortografía',
    message: 'Se escribe con «c» y luego «s»: «necesitar».',
    fix: (bad) => (/^nese[cs]it/i.test(bad) ? [likeCase(bad, bad.replace(/^nese[cs]it/i, 'necesit'))] : []),
  },
  {
    id: 'PERFACT_ES_PREVEER',
    lang: 'es',
    re: /(?<![\p{L}])(?<bad>preveer(?:lo|la|los|las)?|prevee|preveen|prevees|preveemos|preveyó|preveyeron|preveyendo)(?![\p{L}])/giu,
    title: 'Ortografía',
    message: 'El verbo es «prever» (pre + ver) y se conjuga como «ver»: prevé, previó, previendo.',
    fix: (bad) => {
      const forms: Record<string, string> = {
        prevee: 'prevé', preveen: 'prevén', prevees: 'prevés', preveemos: 'prevemos',
        preveyó: 'previó', preveyeron: 'previeron', preveyendo: 'previendo',
      };
      const low = bad.toLowerCase();
      return [likeCase(bad, forms[low] ?? low.replace(/^preveer/, 'prever'))];
    },
  },
  {
    id: 'PERFACT_ES_HAY_AHI',
    lang: 'es',
    re: /(?<=^|[.!?¿¡] )(?<bad>Ahí)(?= (?:muchos|muchas|mucho|mucha|pocos|pocas|varios|varias|algunos|algunas|demasiados|demasiadas|que|un|una|dos|tres)(?![\p{L}]))/gu,
    title: 'Palabra confundida',
    message: '«Ahí» indica lugar. Para decir que algo existe se usa «hay», del verbo haber.',
    fix: () => ['Hay'],
  },

  {
    id: 'PERFACT_ES_COMA_MARCADOR',
    lang: 'es',
    // Al empezar la frase. LanguageTool ya avisa de «Sin embargo» y «Por otro lado»; estos se le escapan.
    re: /(?<=(?:^|[.!?…:;]\s+)["«“(¿¡]?)(?<bad>No obstante|Es decir|Por ejemplo|Por lo tanto|Por tanto|Por consiguiente|Por último|Por una parte|Por otra parte|En cambio|En primer lugar|En segundo lugar|En tercer lugar|En resumen|En conclusión|En definitiva|De hecho|Asimismo|Así pues|O sea|Por supuesto|En cualquier caso|De todos modos|De todas formas|En realidad|Además)(?= (?!(?:de|del|que|tiempo|como)(?![\p{L}]))\p{Ll})/gu,
    title: 'Puntuación',
    message: 'Este conector va seguido de coma cuando abre la frase.',
    fix: (bad) => [`${bad},`],
  },
  {
    id: 'PERFACT_ES_QUE_COMA',
    lang: 'es',
    // «Pienso que, es tarde»: la coma separa el verbo de lo que dice. Si hay otra coma antes del
    // final, es un inciso («creo que, sin duda, …») y está bien; si hay una antes, puede cerrar uno.
    re: /(?<![\p{L}])(?<!,[^.!?…,]*)(?<bad>(?:creo|pienso|opino|dijo|dije|dice|digo|sé|sabemos|parece|espero|considero|afirma|explica|demuestra|significa|resulta|veo|vemos) que,)(?= [^,.;:!?]*(?:[.;:!?…]|$))/giu,
    title: 'Puntuación',
    message: 'No va coma entre «que» y lo que sigue, salvo que abra un inciso que se cierre con otra coma.',
    fix: (bad) => [bad.slice(0, -1)],
  },
  // ---------- inglés ----------
  {
    id: 'PERFACT_EN_THEIR_GOING',
    lang: 'en',
    re: /(?<![\p{L}'’])(?<bad>their)(?= (?:going to|not|gonna|coming to|trying to|planning to|supposed to|about to|here|late|ready|happy|right|wrong)(?![\p{L}]))/giu,
    title: 'Palabra confundida',
    message: '«Their» es el posesivo (su). Aquí hace falta «they’re», la forma corta de «they are».',
    fix: same("they're"),
  },
  {
    id: 'PERFACT_EN_OVER_THEIR',
    lang: 'en',
    re: /(?<=(?<![\p{L}])(?:over|out|up|down|in|right|from|go|went|been|was|is|are) )(?<bad>their)(?=[.,;!?]| (?:on|in|at|by|near|and|but|when|for|with|is|are|was|were)(?![\p{L}]))/giu,
    title: 'Palabra confundida',
    message: '«Their» es el posesivo (su). Para el lugar se escribe «there».',
    fix: same('there'),
  },
  {
    id: 'PERFACT_EN_THERE_NOUN',
    lang: 'en',
    re: /(?<=(?<![\p{L}])(?:forgot|lost|brought|left|did|finished|took|sold|changed|opened|closed|shared|sent|missed|love|loved|like|liked|in|on|with|for|of|all|at) )(?<bad>there)(?= (?:homework|house|home|car|cars|keys|parents|friends|children|kids|names?|own|books|phones?|jobs?|work|team|company|money|opinions?|ideas?|lives?|hands|eyes|way|time|turn|fault|problem|dog|cat|family|teacher|mother|father)(?![\p{L}]))/giu,
    title: 'Palabra confundida',
    message: '«There» indica lugar. El posesivo (su, de ellos) es «their».',
    fix: same('their'),
  },
  {
    id: 'PERFACT_EN_THEYRE_NOUN',
    lang: 'en',
    re: /(?<![\p{L}])(?<bad>they['’]re)(?= (?:house|home|car|cars|keys|parents|friends|children|kids|names?|own|books|phones?|jobs?|team|company|money|opinions?|ideas?|lives?|dog|cat|family|teacher|mother|father|homework) (?:is|are|was|were|has|have|will|can|did|does|do)(?![\p{L}]))/giu,
    title: 'Palabra confundida',
    message: '«They’re» significa «they are». El posesivo (su, de ellos) es «their».',
    fix: same('their'),
  },
  {
    id: 'PERFACT_EN_YOURE_NOUN',
    lang: 'en',
    re: /(?<=(?<![\p{L}])(?:me|us|him|her|them|with|for|of|in|on|is|at|about|to|check|update|share|bring|use|open|send) )(?<bad>you['’]re)(?= (?:address|name|email|e-mail|phone|number|password|account|order|help|time|opinion|feedback|answer|reply|message|house|car|team|work|job|friend|family|idea|plan|file|document|report)(?![\p{L}]))/giu,
    title: 'Palabra confundida',
    message: '«You’re» significa «you are». El posesivo (tu) es «your».',
    fix: same('your'),
  },
  {
    id: 'PERFACT_EN_AGE_HAVE',
    lang: 'en',
    re: new RegExp(String.raw`(?<![\p{L}])(?<bad>(?<subj>I|you|we|they|he|she) (?<verb>have|has|had) (?<n>${NUM}) years)(?! old| of| ago|['’]| in | to | left| experience)(?![\p{L}])`, 'giu'),
    title: 'Calco del español',
    message: 'En inglés la edad se dice con el verbo «to be»: «I am 20 years old».',
    fix: (_bad, m) => {
      const subj = m.groups!.subj!;
      const past = m.groups!.verb!.toLowerCase() === 'had';
      const s = subj.toLowerCase();
      const be = past ? (s === 'i' || s === 'he' || s === 'she' ? 'was' : 'were') : s === 'i' ? 'am' : s === 'he' || s === 'she' ? 'is' : 'are';
      return [`${subj} ${be} ${m.groups!.n} years old`];
    },
  },
  {
    id: 'PERFACT_EN_PEOPLE_IS',
    lang: 'en',
    re: /(?<=(?<![\p{L}])(?:people|children|police|men|women) )(?<bad>is|was|has|does)(?! (?:a|an|the) (?:word|term|noun))(?![\p{L}'’])/giu,
    title: 'Concordancia',
    message: 'Este sustantivo es plural en inglés: lleva el verbo en plural.',
    fix: (bad) => [likeCase(bad, { is: 'are', was: 'were', has: 'have', does: 'do' }[bad.toLowerCase()]!)],
  },
  {
    id: 'PERFACT_EN_EVERYBODY_VERB',
    lang: 'en',
    // Sin auxiliar delante («does everybody know», «let everybody know» son correctos).
    re: new RegExp(String.raw`(?<=(?<!(?:do|does|did|will|would|can|could|should|must|may|might|let|lets|make|makes|made|help|helps|to|have|had|see|saw|and|or|not|n['’]t) )(?<![\p{L}])(?:everybody|everyone|nobody|somebody|someone|anybody|anyone|no one) )(?<bad>${BASE_VERBS})(?![\p{L}'’])`, 'giu'),
    title: 'Concordancia',
    message: '«Everybody», «everyone», «nobody»… son singulares: el verbo va en tercera persona.',
    fix: (bad) => [third(bad)],
  },
  {
    id: 'PERFACT_EN_ONE_OF_PLURAL_VERB',
    lang: 'en',
    re: /(?<=(?<![\p{L}])one of (?:my|your|his|her|our|their|the|these|those) \p{L}+s )(?<bad>live|work|know|want|need|like|have|are|were|say|think|study|play|come|go)(?![\p{L}'’])/giu,
    title: 'Concordancia',
    message: 'El sujeto es «one» (uno): el verbo va en singular.',
    fix: (bad) => [third(bad)],
  },
  {
    id: 'PERFACT_EN_NEWS_ARE',
    lang: 'en',
    re: /(?<=(?<![\p{L}])(?:the|this|good|bad|great|no|that) (?:news|information|advice|furniture|homework|luggage|equipment|research|knowledge|evidence|software|feedback) )(?<bad>are|were|have)(?![\p{L}'’])/giu,
    title: 'Concordancia',
    message: 'Este sustantivo es incontable en inglés y va siempre en singular.',
    fix: (bad) => [{ are: 'is', were: 'was', have: 'has' }[bad.toLowerCase()]!],
  },
  {
    id: 'PERFACT_EN_UNCOUNTABLE_PLURAL',
    lang: 'en',
    re: /(?<![\p{L}])(?<bad>advices|informations|furnitures|homeworks|luggages|equipments|knowledges|feedbacks|softwares|researches(?= (?:show|shows|is|are|say|says|suggest|suggests|on|about)))(?![\p{L}])/giu,
    title: 'Incontable',
    message: 'Este sustantivo es incontable en inglés: no tiene plural («some advice», «a piece of advice»).',
    fix: (bad) => [likeCase(bad, bad.toLowerCase() === 'researches' ? 'research' : bad.slice(0, -1))],
  },
  {
    id: 'PERFACT_EN_PREPOSITION',
    lang: 'en',
    re: /(?<![\p{L}])(?<bad>arrive[ds]? to|arriving to|interested on|interested for|good in (?=maths?\b|english\b|spanish\b|sports?\b|languages\b|cooking\b|drawing\b|programming\b|physics\b|chemistry\b|music\b)|depend[s]? of|depending of|consist[s]? in (?=\d|two|three|four|five|several|many)|married with|different that|thinking in (?=you|him|her|them|it\b)|listen(?:ing|ed|s)? (?=music|the radio|him|her|them)|on the weekend(?= of))(?![\p{L}])/giu,
    title: 'Preposición',
    message: 'Este verbo o adjetivo lleva otra preposición en inglés.',
    fix: (bad) => {
      const b = bad.trim().toLowerCase();
      const head = bad.trim().split(' ')[0]!;
      const sp = bad.endsWith(' ') ? ' ' : '';
      if (b.endsWith(' to') && b.startsWith('arriv')) return [`${head} at${sp}`, `${head} in${sp}`];
      if (b.startsWith('interested')) return [`${head} in${sp}`];
      if (b.startsWith('good in')) return [`${head} at${sp}`];
      if (b.startsWith('depend')) return [`${head} on${sp}`];
      if (b.startsWith('consist')) return [`${head} of${sp}`];
      if (b === 'married with') return [`${head} to${sp}`];
      if (b === 'different that') return [`${head} from${sp}`, `${head} than${sp}`];
      if (b.startsWith('thinking in')) return [`${head} about${sp}`, `${head} of${sp}`];
      if (b.startsWith('listen')) return [`${head} to${sp}`];
      return [];
    },
  },
  {
    id: 'PERFACT_EN_MISSING_IT',
    lang: 'en',
    // «Is important to…» al empezar la frase y sin ser pregunta: falta el sujeto «It».
    re: /(?<=^|[.!] )(?<bad>Is)(?= (?:very |really |so |quite |also |not )?(?:important|necessary|possible|impossible|difficult|hard|easy|better|true|clear|obvious|essential|recommended|common|normal|great|nice|good) (?:to|that|for)\b[^?\n]*(?:[.!]|$))/gu,
    title: 'Falta el sujeto',
    message: 'En inglés la frase necesita sujeto: «It is important to…».',
    fix: () => ['It is'],
  },
  {
    id: 'PERFACT_EN_ARTICLE_PROFESSION',
    lang: 'en',
    re: /(?<=(?<![\p{L}])(?:I am|I'm|I’m|he is|she is|he's|she's|he’s|she’s|was|works as|work as|worked as|working as|became|become) )(?<bad>student|teacher|engineer|doctor|nurse|lawyer|developer|programmer|designer|researcher|manager|scientist|architect|journalist|writer|translator|consultant|accountant|waiter|driver)(?![\p{L}])(?! (?:of|at) the year)/giu,
    title: 'Falta el artículo',
    message: 'En inglés las profesiones llevan artículo: «I am a student», «she works as an engineer».',
    fix: (bad) => [`${/^[aeiou]/i.test(bad) ? 'an' : 'a'} ${bad}`],
  },
  {
    id: 'PERFACT_EN_WORDY',
    lang: 'en',
    re: /(?<![\p{L}])(?<bad>in order to|due to the fact that|at this point in time|in the event that|with regard to|in spite of the fact that|for the purpose of|has the ability to|have the ability to|a large number of|at the present time)(?![\p{L}])/giu,
    title: 'Más sencillo',
    category: 'clarity',
    message: 'Se puede decir lo mismo con menos palabras.',
    fix: (bad) => {
      const map: Record<string, string> = {
        'in order to': 'to', 'due to the fact that': 'because', 'at this point in time': 'now', 'in the event that': 'if',
        'with regard to': 'about', 'in spite of the fact that': 'although', 'for the purpose of': 'for', 'has the ability to': 'can',
        'have the ability to': 'can', 'a large number of': 'many', 'at the present time': 'now',
      };
      return [likeCase(bad, map[bad.toLowerCase()]!)];
    },
  },
  {
    id: 'PERFACT_EN_PLURAL_APOSTROPHE',
    lang: 'en',
    // «both of my brother's live», «fresh apple's and orange's»: plural con apóstrofo.
    re: /(?<=(?<![\p{L}])(?:both of my|both of the|all of my|all my|two|three|four|five|six|many|several|some|few|these|those|fresh|sell|sells|and) )(?<bad>\p{Ll}{3,}['’]s)(?= (?:and|or|are|were|live|work|have|do)(?![\p{L}])|[.,;!?]|$)/gu,
    title: 'Apóstrofo',
    message: 'El plural no lleva apóstrofo; el apóstrofo indica posesión o contracción.',
    fix: (bad) => (/^(it|that|there|here|what|who|he|she|let|one)['’]s$/i.test(bad) ? [] : [bad.replace(/['’]s$/, 's')]),
  },
  // ── Modo exigente ────────────────────────────────────────────────────────────────────
  {
    id: 'PERFACT_ES_MULETILLA',
    lang: 'es',
    picky: true,
    re: /(?<![\p{L}])(?<bad>a día de hoy|en la actualidad|poner en valor|llevar a cabo|es por ello que|es por eso que|con el objetivo de|con la finalidad de|en base a|debido al hecho de que|en el caso de que|a pesar del hecho de que|hacer uso de|dar comienzo a)(?![\p{L}])/giu,
    title: 'Más sencillo',
    category: 'clarity',
    message: 'Fórmula de relleno: hay una manera más corta y directa de decirlo.',
    fix: (bad) => {
      const map: Record<string, string[]> = {
        'a día de hoy': ['hoy', 'actualmente'], 'en la actualidad': ['hoy', 'actualmente'], 'poner en valor': ['valorar', 'destacar'],
        'llevar a cabo': ['hacer', 'realizar'], 'es por ello que': ['por eso'], 'es por eso que': ['por eso'],
        'con el objetivo de': ['para'], 'con la finalidad de': ['para'], 'en base a': ['según', 'a partir de'],
        'debido al hecho de que': ['porque'], 'en el caso de que': ['si'], 'a pesar del hecho de que': ['aunque'],
        'hacer uso de': ['usar'], 'dar comienzo a': ['empezar'],
      };
      return map[bad.toLowerCase()]!.map((r) => likeCase(bad, r));
    },
  },
  {
    id: 'PERFACT_EN_FILLER',
    lang: 'en',
    picky: true,
    re: /(?<![\p{L}])(?<bad>really very|very unique|completely unique|in my opinion,? I think|I personally think|basically,? |the reason why is because|each and every|first and foremost|at the end of the day|needless to say,? |it goes without saying that |make use of|a majority of|is able to|are able to)(?![\p{L}])/giu,
    title: 'Más sencillo',
    category: 'clarity',
    message: 'Relleno: la frase dice lo mismo, y con más fuerza, sin él.',
    fix: (bad) => {
      const key = bad.toLowerCase().replace(/,? $/, '').replace(',', '');
      const map: Record<string, string> = {
        'really very': 'very', 'very unique': 'unique', 'completely unique': 'unique', 'in my opinion i think': 'I think',
        'i personally think': 'I think', basically: '', 'the reason why is because': 'the reason is that', 'each and every': 'every',
        'first and foremost': 'first', 'at the end of the day': 'in the end', 'needless to say': '', 'it goes without saying that': '',
        'make use of': 'use', 'a majority of': 'most', 'is able to': 'can', 'are able to': 'can',
      };
      const fixed = map[key];
      if (fixed === undefined || fixed === '') return [];
      return [fixed === 'I think' ? fixed : likeCase(bad, fixed)];
    },
  },
  {
    id: 'PERFACT_EN_COMMA_INTRO',
    lang: 'en',
    // Al empezar la frase. LanguageTool ya avisa de «However» y «Therefore»; estos se le escapan.
    re: /(?<=(?:^|[.!?:;]\s+)["“(]?)(?<bad>On the other hand|For example|For instance|In addition|In conclusion|In fact|As a result|Furthermore|Moreover|Nevertheless|Consequently|In other words|Of course|First of all|In short|In summary|Additionally|Unfortunately|Fortunately)(?= \p{Ll})/gu,
    title: 'Puntuación',
    message: 'An introductory phrase at the start of a sentence is followed by a comma.',
    fix: (bad) => [`${bad},`],
  },
  {
    id: 'PERFACT_EN_COMMA_THAT',
    lang: 'en',
    re: /(?<![\p{L}])(?<!,[^.!?,]*)(?<bad>(?:think|thought|said|say|says|believe|believed|know|knew|hope|guess|feel|felt|mean|meant|realized|realised|noticed|found|showed|shows|suggest|suggests|suggested), that)(?= [^,.;:!?]*(?:[.;:!?]|$))/giu,
    title: 'Puntuación',
    message: 'No comma before «that» when it introduces what is said or thought.',
    fix: (bad) => [bad.replace(', ', ' ')],
  },
];

const LONG_SENTENCE = 40;

/** Frases de más de 40 palabras: cuesta seguirlas. Solo en modo exigente. */
function longSentences(para: string): CustomMatch[] {
  if (/^\s*(?:[-*+•]|\d+[.)]|#{1,6}|>|\|)\s/.test(para)) return [];
  const out: CustomMatch[] = [];
  for (const m of para.matchAll(/[^.!?…]+(?:[.!?…]+["'»”)]*|$)/g)) {
    const sentence = m[0].trim();
    const words = sentence.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)?.length ?? 0;
    if (words <= LONG_SENTENCE) continue;
    out.push({
      offset: m.index + m[0].indexOf(sentence),
      length: sentence.length,
      ruleId: 'PERFACT_FRASE_LARGA',
      title: 'Frase larga',
      category: 'clarity',
      message: `Esta frase tiene ${words} palabras y cuesta seguirla. Pártela en dos, o selecciónala y prueba «Más claro» en Reescribir.`,
      replacements: [],
      issueType: 'style',
    });
  }
  return out;
}

/**
 * Huecos marcados para rellenar luego: `##` suelto o `##nota##` («##poner la cifra##»).
 * Un título de markdown («## Instalación», a principio de línea y con espacio) no es un hueco.
 * Sale en cualquier idioma y modo, para que no se quede ninguno sin rellenar.
 */
function gaps(para: string): CustomMatch[] {
  const out: CustomMatch[] = [];
  // La nota va pegada a las almohadillas («##nota##»): así «un ## en 2025 y ## en 2026» son dos huecos.
  for (const m of para.matchAll(/(?<![\p{L}\p{N}#])##(?:[^#\s][^#\n]{0,78}?(?<=[^#\s])##)?(?![\p{L}\p{N}#])/gu)) {
    const rest = para.slice(m.index + m[0].length);
    if (m[0] === '##' && para.slice(0, m.index).trim() === '' && /^\s+\S/.test(rest)) continue; // título
    const note = m[0].length > 2 ? m[0].slice(2, -2).trim() : '';
    out.push({
      offset: m.index,
      length: m[0].length,
      ruleId: 'PERFACT_HUECO',
      title: 'Hueco por rellenar',
      category: 'clarity',
      message: note ? `Lo marcaste para rellenarlo luego: «${note}».` : 'Lo marcaste para rellenarlo luego.',
      replacements: [],
      issueType: 'style',
    });
  }
  return out;
}

// Palabras largas que se repiten por fuerza (enlaces, verbos auxiliares, cuantificadores).
const REPEAT_OK: Record<Lang, Set<string>> = {
  es: new Set(
    `porque cuando donde entre sobre hasta desde también además siempre nuestro nuestra nuestros nuestras vuestro
    vuestra aquel aquella aquellos aquellas estos estas esos esas otros otras mismo misma mismos mismas todos todas
    puede pueden podemos tiene tienen tenemos hacer había habían estaba estaban están estar siendo mucho mucha muchos
    muchas menos antes después mientras aunque según durante contra tanto tanta tantos tantas cuanto cuales quien
    quienes ellos ellas nosotros nosotras usted ustedes solo sólo parte forma manera ahora luego bien están algún
    alguna algunos algunas ningún ninguna cualquier hacia sería serían habrá debe deben haber hemos había`.split(/\s+/),
  ),
  en: new Set(
    `about after again which their there these those would could should where while other others being because before
    under between through every still might never always their theirs itself themselves another without within
    whether whose should cannot doesn't don't isn't aren't wasn't weren't there's that's what's people things thing
    really maybe often first second`.split(/\s+/),
  ),
};
// Palabras entre una y otra: muy seguidas casi siempre suena mal; a más distancia es cuestión de estilo
// (en textos técnicos el término se repite a propósito), así que solo en el modo exigente.
const REPEAT_WINDOW = { normal: 8, picky: 20 };
const REPEAT_MIN = 6; // letras

/** Raíz aproximada: sin plural. Dos formas largas con el mismo comienzo cuentan como repetición («realizar» / «realizado»). */
function sameRoot(a: string, b: string): boolean {
  const strip = (w: string) => w.replace(/(?:es|s)$/, '');
  if (strip(a) === strip(b)) return true;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return i >= 7 && i >= 0.8 * Math.min(a.length, b.length);
}

/**
 * La misma palabra (o la misma raíz) dos veces en pocas palabras: «El proyecto avanza y el
 * proyecto…». Avisa en la segunda. Sin nombres propios ni siglas (se repiten a propósito).
 */
function repetitions(para: string, lang: Lang, picky: boolean): CustomMatch[] {
  const window = picky ? REPEAT_WINDOW.picky : REPEAT_WINDOW.normal;
  const words = [...para.matchAll(/[\p{L}][\p{L}'’-]*/gu)];
  const out: CustomMatch[] = [];
  const flagged = new Set<number>();
  for (let i = 0; i < words.length; i++) {
    const w = words[i]![0];
    const low = w.toLowerCase();
    if (low.length < REPEAT_MIN || /^\p{Lu}/u.test(w) || REPEAT_OK[lang].has(low)) continue;
    for (let j = i - 1; j >= Math.max(0, i - window); j--) {
      const prev = words[j]![0];
      if (flagged.has(j) || /^\p{Lu}/u.test(prev) && j !== 0) continue;
      if (!sameRoot(prev.toLowerCase(), low)) continue;
      flagged.add(i);
      out.push({
        offset: words[i]!.index,
        length: w.length,
        ruleId: 'PERFACT_REPETICION',
        title: 'Repetición',
        category: 'engagement',
        message: `«${prev}» ya sale ${i - j} ${i - j === 1 ? 'palabra' : 'palabras'} antes. Para que no suene repetido, usa un sinónimo o reformula.`,
        replacements: [],
        issueType: 'style',
      });
      break;
    }
  }
  return out;
}

/** Aplica las reglas del idioma a un párrafo. Los avisos pueden solaparse: lo resuelve mergeIssues. */
export function customMatches(para: string, lang: Lang, picky = false): CustomMatch[] {
  const out: CustomMatch[] = [...gaps(para), ...repetitions(para, lang, picky), ...(picky ? longSentences(para) : [])];
  for (const rule of RULES) {
    if (rule.lang !== lang || (rule.picky && !picky)) continue;
    rule.re.lastIndex = 0;
    for (let m; (m = rule.re.exec(para)); ) {
      if (m[0] === '') rule.re.lastIndex++;
      const bad = m.groups?.bad ?? m[0];
      const offset = m.index + m[0].indexOf(bad);
      const replacements = rule.fix(bad, m).filter((r) => r !== bad);
      if (replacements.length === 0) continue;
      const trimmed = bad.trimEnd();
      out.push({
        offset,
        length: trimmed.length,
        ruleId: rule.id,
        title: rule.title,
        category: rule.category ?? 'correctness',
        message: rule.message,
        replacements: replacements.map((r) => r.trimEnd()),
        issueType: rule.category ? 'style' : 'grammar',
      });
    }
  }
  return out;
}
