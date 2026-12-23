// Banco de pruebas de la calidad de detección del corrector de PERFACT.
//
// Dos tipos de caso:
//  - ErrorCase: una o dos frases con uno o más errores conocidos. `bad` es el tramo
//    exacto erróneo dentro de `text` (o el tramo que un aviso debe cubrir o solapar,
//    p. ej. la palabra a la que le falta el «¿» delante); `good` son las correcciones
//    aceptables de ese tramo.
//  - CleanCase: prosa correcta. Cualquier aviso es un falso positivo.
//
// `bad` se localiza como palabra completa (no dentro de otra palabra). Si aparece
// varias veces, `occurrence` (base 0) dice cuál es la errónea.

export type Lang = 'en' | 'es';

export interface ExpectedError {
  bad: string;
  good: string[];
  /** Qué aparición de `bad` es la errónea (base 0). Por defecto, la primera. */
  occurrence?: number;
}

export interface ErrorCase {
  id: string;
  lang: Lang;
  text: string;
  errors: ExpectedError[];
  kind: string;
}

export interface CleanCase {
  id: string;
  lang: Lang | 'mixed';
  text: string;
  clean: true;
  /** Solo en 'mixed': idioma esperado de cada línea no vacía, en orden. */
  lineLangs?: Lang[];
}

export type Case = ErrorCase | CleanCase;

// ───────────────────────── ayudantes de construcción ─────────────────────────

type Err = [bad: string, ...good: string[]] | ExpectedError;

const counters = new Map<string, number>();
function nextId(prefix: string): string {
  const n = (counters.get(prefix) ?? 0) + 1;
  counters.set(prefix, n);
  return `${prefix}-${String(n).padStart(2, '0')}`;
}
const slug = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/gi, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();

function e(lang: Lang, kind: string, text: string, ...errs: Err[]): ErrorCase {
  return {
    id: nextId(`${lang}-${slug(kind)}`),
    lang,
    kind,
    text,
    errors: errs.map((x) => (Array.isArray(x) ? { bad: x[0], good: x.slice(1) } : x)),
  };
}

function clean(lang: Lang, text: string): CleanCase {
  return { id: nextId(`clean-${lang}`), lang, text, clean: true };
}

/** Documento mezclado: cada parte es un bloque (puede tener varias líneas) en un idioma. */
function mixed(...parts: [Lang, string][]): CleanCase {
  const lineLangs: Lang[] = [];
  for (const [lang, block] of parts)
    for (const line of block.split('\n')) if (line.trim()) lineLangs.push(lang);
  return {
    id: nextId('clean-mixed'),
    lang: 'mixed',
    text: parts.map((p) => p[1]).join('\n\n'),
    clean: true,
    lineLangs,
  };
}

// ════════════════════════════════ ESPAÑOL ════════════════════════════════

const ES: ErrorCase[] = [
  // Tildes que faltan o sobran
  e('es', 'tilde', 'La reunion de mañana se ha cambiado a las diez.', ['reunion', 'reunión']),
  e('es', 'tilde', 'Gracias por tu rapida respuesta.', ['rapida', 'rápida']),
  e('es', 'tilde', 'Te envío el articulo que me pediste la semana pasada.', ['articulo', 'artículo']),
  e('es', 'tilde', 'Ayer el profesor explico el tema de las integrales.', ['explico', 'explicó']),
  e('es', 'tilde', 'El exámen de física fue más difícil de lo esperado.', ['exámen', 'examen']),
  e('es', 'tilde', 'Te lo dí ayer en la biblioteca.', ['dí', 'di']),
  e('es', 'tilde', 'Mañana tengo que ir al medico a recoger los analisis.', ['medico', 'médico'], ['analisis', 'análisis']),
  e('es', 'tilde', 'La informacion que nos dieron era incompleta.', ['informacion', 'información']),
  e('es', 'tilde', 'El sabado llegue tarde porque perdí el autobús.', ['sabado', 'sábado'], ['llegue', 'llegué']),

  // Tilde diacrítica
  e('es', 'tilde-diacritica', 'El informe esta casi terminado, solo falta la conclusión.', ['esta', 'está']),
  e('es', 'tilde-diacritica', 'Necesito mas tiempo para acabar la práctica.', ['mas', 'más']),
  e('es', 'tilde-diacritica', 'Pregúntale a el si puede venir el jueves.', ['el', 'él']),
  e('es', 'tilde-diacritica', '¿Tu sabes a qué hora empieza la clase?', ['Tu', 'Tú']),
  e('es', 'tilde-diacritica', 'Me preguntó por la cena y le dije que si, que iría.', ['si', 'sí']),
  e('es', 'tilde-diacritica', '¿Como quieres que te envíe los archivos?', ['Como', 'Cómo']),
  e('es', 'tilde-diacritica', 'No sé cuando llegará el paquete.', ['cuando', 'cuándo']),
  e('es', 'tilde-diacritica', '¿Que te parece si quedamos el viernes?', ['Que', 'Qué']),
  e('es', 'tilde-diacritica', 'Aún no se si podré ir a la cena.', ['se', 'sé']),
  e('es', 'tilde-diacritica', '¿Donde has dejado las llaves del coche?', ['Donde', 'Dónde']),
  e('es', 'tilde-diacritica', 'Quiero que me de su opinión sobre el proyecto.', ['de', 'dé']),
  e('es', 'tilde-diacritica', 'Solo quiero un te con limón, por favor.', ['te', 'té']),
  e('es', 'tilde-diacritica', 'A mi no me han avisado del cambio de aula.', ['mi', 'mí']),

  // haber / a ver
  e('es', 'haber/a ver', 'Voy haber si han publicado ya las notas.', ['haber', 'a ver']),
  e('es', 'haber/a ver', 'Tiene que a ver algún error en los datos.', ['a ver', 'haber']),
  e('es', 'haber/a ver', 'Haber cuándo quedamos para tomar un café.', ['Haber', 'A ver']),

  // por que / porque / por qué / porqué
  e('es', 'porque', 'No entiendo porque no me ha contestado todavía.', ['porque', 'por qué']),
  e('es', 'porque', '¿Porqué no viniste ayer a clase?', ['Porqué', 'Por qué']),
  e('es', 'porque', 'No fui a la fiesta por que estaba enfermo.', ['por que', 'porque']),
  e('es', 'porque', 'Nadie me ha explicado el por qué de ese cambio.', ['por qué', 'porqué']),
  e('es', 'porque', '¿Porque no me llamaste cuando llegaste?', ['Porque', 'Por qué']),

  // Homófonos: hecho/echo, haya/halla/allá, vaya/valla, tuvo/tubo, hay/ahí/ay
  e('es', 'homophone', 'He echo todos los ejercicios del tema tres.', ['echo', 'hecho']),
  e('es', 'homophone', 'Te hecho mucho de menos desde que te fuiste.', ['hecho', 'echo']),
  e('es', 'homophone', 'De echo, creo que deberíamos repetir el experimento.', ['echo', 'hecho']),
  e('es', 'homophone', 'Espero que halla llegado bien a casa.', ['halla', 'haya']),
  e('es', 'homophone', 'No creo que aya ningún problema con la entrega.', ['aya', 'haya']),
  e('es', 'homophone', 'Cuando llegues haya, llámame.', ['haya', 'allá', 'allí']),
  e('es', 'homophone', 'Espero que te valla muy bien en el examen.', ['valla', 'vaya']),
  e('es', 'homophone', 'El perro saltó la vaya del jardín.', ['vaya', 'valla']),
  e('es', 'homophone', 'Ayer tubo que quedarse a trabajar hasta tarde.', ['tubo', 'tuvo']),
  e('es', 'homophone', 'El agua sale por un tuvo de plástico.', ['tuvo', 'tubo']),
  e('es', 'homophone', 'Ahí muchas cosas que todavía no entiendo.', ['Ahí', 'Hay']),
  e('es', 'homophone', 'Deja los libros hay, encima de la mesa.', ['hay', 'ahí']),
  e('es', 'homophone', 'No ay nadie en la oficina a estas horas.', ['ay', 'hay']),

  // sino / si no
  e('es', 'sino/si no', 'No fue culpa mía, si no de la empresa de transporte.', ['si no', 'sino']),
  e('es', 'sino/si no', 'Avísame antes, sino no podré ir a recogerte.', ['sino', 'si no']),

  // Concordancia de género y número (también a distancia)
  e('es', 'agreement', 'Las casas blanco del pueblo son muy bonitas.', ['blanco', 'blancas']),
  e('es', 'agreement', 'La problema principal es la falta de tiempo.', ['La problema', 'El problema']),
  e('es', 'agreement', 'Los resultados del experimento fue muy positivos.', ['fue', 'fueron']),
  e('es', 'agreement', 'Me he comprado unos pantalones nuevo para la boda.', ['nuevo', 'nuevos']),
  e('es', 'agreement', 'Este semana tenemos tres entregas.', ['Este', 'Esta']),
  e('es', 'agreement', 'Se vende pisos en el centro de la ciudad.', ['vende', 'venden']),
  e('es', 'agreement', 'Dile a tus padres que vengan a cenar el domingo.', ['Dile', 'Diles']),
  e('es', 'agreement-distance', 'Las medidas que tomó el gobierno durante la crisis fueron insuficiente.', ['insuficiente', 'insuficientes']),
  e('es', 'agreement-distance', 'La propuesta que presentaron los alumnos de segundo curso fue rechazado.', ['rechazado', 'rechazada']),
  e('es', 'agreement-distance', 'El grupo de estudiantes llegaron tarde a la conferencia.', ['llegaron', 'llegó']),
  e('es', 'agreement-distance', 'Los documentos que me enviaste ayer por correo está incompletos.', ['está', 'están']),

  // haber impersonal
  e('es', 'haber-impersonal', 'Habían muchas personas esperando en la puerta.', ['Habían', 'Había']),
  e('es', 'haber-impersonal', 'Hubieron varios problemas durante la instalación.', ['Hubieron', 'Hubo']),
  e('es', 'haber-impersonal', 'Han habido muchos cambios en la empresa este año.', ['Han habido', 'Ha habido']),

  // laísmo / leísmo
  e('es', 'laismo-leismo', 'A María la dije que viniera pronto.', ['la', 'le']),
  e('es', 'laismo-leismo', 'La regalé un libro a mi madre por su cumpleaños.', ['La', 'Le']),
  e('es', 'laismo-leismo', 'El libro le compré en una librería de segunda mano.', ['le', 'lo']),

  // dequeísmo y queísmo
  e('es', 'dequeismo', 'Pienso de que deberíamos empezar antes.', ['de que', 'que']),
  e('es', 'dequeismo', 'Me dijo de que no podía venir a la reunión.', ['de que', 'que']),
  e('es', 'dequeismo', 'Creo de que es la mejor opción para todos.', ['de que', 'que']),
  e('es', 'queismo', 'Me alegro que hayas aprobado el examen.', ['alegro que', 'alegro de que']),
  e('es', 'queismo', 'Estoy seguro que lo vamos a conseguir.', ['seguro que', 'seguro de que']),
  e('es', 'queismo', 'Me acuerdo que de pequeño iba mucho a ese parque.', ['acuerdo que', 'acuerdo de que']),

  // «detrás mío»
  e('es', 'posesivo-adverbio', 'Mi hermano estaba sentado detrás mío en el cine.', ['detrás mío', 'detrás de mí']),
  e('es', 'posesivo-adverbio', 'El coche se paró delante nuestro.', ['delante nuestro', 'delante de nosotros']),
  e('es', 'posesivo-adverbio', 'Se sentó cerca tuyo durante toda la conferencia.', ['cerca tuyo', 'cerca de ti']),

  // Mayúsculas
  e('es', 'capitalization', 'La entrega es el Lunes a primera hora.', ['Lunes', 'lunes']),
  e('es', 'capitalization', 'Nos vemos en Marzo, después de los exámenes.', ['Marzo', 'marzo']),
  e('es', 'capitalization', 'hola, te escribo para confirmar la cita.', ['hola', 'Hola']),
  e('es', 'capitalization', 'Vivo en madrid desde hace tres años.', ['madrid', 'Madrid']),
  e('es', 'capitalization', 'La reunión será el Martes 3 de Noviembre.', ['Martes', 'martes'], ['Noviembre', 'noviembre']),

  // Falta el signo de apertura
  e('es', 'apertura', 'Cuándo podemos reunirnos para hablar del proyecto?', ['Cuándo', '¿Cuándo']),
  e('es', 'apertura', 'Qué alegría verte por aquí!', ['Qué', '¡Qué']),
  e('es', 'apertura', 'Hola, Marta, cómo estás?', ['cómo', '¿cómo']),
  e('es', 'apertura', 'Puedes enviarme el archivo antes de las cinco?', ['Puedes', '¿Puedes']),

  // Puntuación
  e('es', 'punctuation', 'Los alumnos de primero, tienen el examen el martes.', ['primero,', 'primero']),
  e('es', 'punctuation', 'Mi hermana, trabaja en un hospital de Valencia.', ['hermana,', 'hermana']),
  e('es', 'punctuation', 'He terminado el trabajo.Mañana te lo mando.', ['trabajo.Mañana', 'trabajo. Mañana']),
  e('es', 'punctuation', 'No obstante seguiremos con el calendario previsto.', ['No obstante', 'No obstante,']),
  e('es', 'punctuation', 'Llegó tarde. Es decir no pudo presentar.', ['Es decir', 'Es decir,']),
  e('es', 'punctuation', 'Pienso que, deberíamos avisar al profesor.', ['Pienso que,', 'Pienso que']),
  e('es', 'punctuation', 'Por ejemplo el sensor de distancia falla con el sol.', ['Por ejemplo', 'Por ejemplo,']),

  // Imperativos con -r
  e('es', 'imperativo', 'Niños, callaros de una vez.', ['callaros', 'callaos']),
  e('es', 'imperativo', 'Sentaros, por favor, que vamos a empezar.', ['Sentaros', 'Sentaos']),

  // Verbos mal conjugados y vulgarismos
  e('es', 'conjugation', 'Espero que no haiga problemas con el pago.', ['haiga', 'haya']),
  e('es', 'conjugation', 'Ayer andé más de diez kilómetros por la sierra.', ['andé', 'anduve']),
  e('es', 'conjugation', 'Me dijistes que vendrías a las ocho.', ['dijistes', 'dijiste']),
  e('es', 'conjugation', '¿Vistes el partido de anoche?', ['Vistes', 'Viste']),
  e('es', 'conjugation', 'Con esta maleta no cabo en el ascensor.', ['cabo', 'quepo']),
  e('es', 'conjugation', 'Si lo sabría, te lo diría.', ['sabría', 'supiera', 'supiese']),
  e('es', 'conjugation', 'Hay que preveer los posibles fallos antes de empezar.', ['preveer', 'prever']),
  e('es', 'conjugation', 'El conductor no conducío con cuidado y se salió de la carretera.', ['conducío', 'condujo']),
  e('es', 'vulgarismo', 'Contra más estudio, menos entiendo.', ['Contra más', 'Cuanto más']),
  e('es', 'vulgarismo', 'Me se ha olvidado la cartera en casa.', ['Me se', 'Se me']),
  e('es', 'vulgarismo', 'Este método es más mejor que el anterior.', ['más mejor', 'mejor']),

  // Estilo: «a nivel de», «en base a», gerundio de posterioridad
  e('es', 'style', 'A nivel de precio, este portátil es mejor que el otro.', ['A nivel de', 'En cuanto al', 'En cuanto a', 'Respecto al', 'Por']),
  e('es', 'style', 'En base a los resultados, cambiaremos el diseño.', ['En base a', 'Con base en', 'Basándonos en', 'Según', 'A partir de']),
  e('es', 'style', 'El ladrón huyó en una moto, siendo detenido horas después.', ['siendo detenido', 'y fue detenido']),

  // b/v y h
  e('es', 'b/v-h', 'Ayer iva a llamarte, pero se me olvidó.', ['iva', 'iba']),
  e('es', 'b/v-h', 'Aver si mañana tenemos más suerte.', ['Aver', 'A ver']),
  e('es', 'b/v-h', 'Van a exibir sus cuadros en una galería del centro.', ['exibir', 'exhibir']),
  e('es', 'b/v-h', 'Tubimos que cancelar el viaje por la lluvia.', ['Tubimos', 'Tuvimos']),
  e('es', 'b/v-h', 'Estaba completamente absorvido por el trabajo.', ['absorvido', 'absorbido']),
  e('es', 'b/v-h', 'Voy ha llamar al médico esta tarde.', ['ha', 'a']),
  e('es', 'b/v-h', 'Mi hermano a terminado la carrera este año.', ['a', 'ha']),
  e('es', 'b/v-h', 'Mañana tengo una entrebista de trabajo.', ['entrebista', 'entrevista']),
  e('es', 'b/v-h', 'Ojalá llueba pronto, porque el campo está muy seco.', ['llueba', 'llueva']),

  // Palabras pegadas o separadas
  e('es', 'word-split', 'A parte de eso, todo salió bien.', ['A parte', 'Aparte']),
  e('es', 'word-split', 'Me gusta sobretodo la parte final del libro.', ['sobretodo', 'sobre todo']),
  e('es', 'word-split', 'No tengo tiempo, osea, no voy a poder ir.', ['osea', 'o sea']),
  e('es', 'word-split', 'Asique mañana nos vemos a las nueve.', ['Asique', 'Así que']),
  e('es', 'word-split', 'Lo supe atraves de un amigo.', ['atraves', 'a través']),
  e('es', 'word-split', 'Porfavor, confirma tu asistencia antes del viernes.', ['Porfavor', 'Por favor']),

  // Contracciones
  e('es', 'contraction', 'Fui a el médico porque me dolía la espalda.', ['a el', 'al']),
  e('es', 'contraction', 'Acabo de volver de el trabajo.', ['de el', 'del']),

  // Redundancias
  e('es', 'redundancy', 'Voy a subir arriba a por la chaqueta.', ['subir arriba', 'subir']),
  e('es', 'redundancy', 'Tenemos que volver a repetir el experimento desde cero.', ['volver a repetir', 'repetir']),
  e('es', 'redundancy', 'Salió afuera a tomar el aire.', ['Salió afuera', 'Salió']),

  // Anglicismos de falso amigo
  e('es', 'false-friend', 'Voy a aplicar a esa oferta de trabajo.', ['aplicar a', 'solicitar', 'presentarme a']),
  e('es', 'false-friend', 'Hay que remover ese archivo del servidor.', ['remover', 'eliminar', 'quitar', 'borrar']),
  e('es', 'false-friend', 'El profesor realizó que había un error en el enunciado.', ['realizó', 'se dio cuenta de']),
  e('es', 'false-friend', 'Eventualmente lo conseguiremos si seguimos trabajando.', ['Eventualmente', 'Al final', 'Finalmente', 'Con el tiempo']),

  // Espacios
  e('es', 'spacing', 'Te envío  el presupuesto actualizado.', ['  ', ' ']),
  e('es', 'spacing', 'Hola , ¿puedes llamarme esta tarde?', [' ,', ',']),
  e('es', 'spacing', 'Compré pan , leche y huevos en el mercado.', [' ,', ',']),

  // Erratas y palabra repetida
  e('es', 'typo', 'Nesecito que me envíes la factura hoy.', ['Nesecito', 'Necesito']),
  e('es', 'typo', 'Tengo que hacer la conpra antes de las ocho.', ['conpra', 'compra']),
  e('es', 'typo', 'Cuando llegemos al hotel te aviso.', ['llegemos', 'lleguemos']),
  e('es', 'repeated-word', 'Te mando el el archivo adjunto.', ['el el', 'el']),
];

// ════════════════════════════════ ENGLISH ════════════════════════════════

const EN: ErrorCase[] = [
  // their / there / they're
  e('en', 'homophone', 'Their going to announce the results tomorrow.', ['Their', "They're", 'They are']),
  e('en', 'homophone', 'I left my keys over their on the table.', ['their', 'there']),
  e('en', 'homophone', 'The students forgot there homework again.', ['there', 'their']),
  e('en', 'homophone', "They're house is at the end of the street.", ["They're", 'Their']),
  // its / it's
  e('en', 'homophone', "The company changed it's logo last year.", ["it's", 'its']),
  e('en', 'homophone', 'Its going to rain all weekend.', ['Its', "It's", 'It is']),
  e('en', 'homophone', 'I think its a great idea.', ['its', "it's", 'it is']),
  // your / you're
  e('en', 'homophone', 'Your going to love this restaurant.', ['Your', "You're", 'You are']),
  e('en', 'homophone', "Please send me you're address.", ["you're", 'your']),
  e('en', 'homophone', 'Let me know if your available on Friday.', ['your', "you're", 'you are']),
  // then / than
  e('en', 'homophone', 'She is taller then her brother.', ['then', 'than']),
  e('en', 'homophone', 'We had dinner and than we went home.', ['than', 'then']),
  // affect / effect
  e('en', 'homophone', 'The new policy will effect all employees.', ['effect', 'affect']),
  e('en', 'homophone', 'The medicine had no affect on him.', ['affect', 'effect']),
  // lose / loose
  e('en', 'homophone', "I don't want to loose my job.", ['loose', 'lose']),
  e('en', 'homophone', 'These trousers are too lose around the waist.', ['lose', 'loose']),
  // to / too
  e('en', 'homophone', 'It is to late to change the plan.', ['to', 'too']),
  e('en', 'homophone', 'I want to go too the party.', ['too', 'to']),
  e('en', 'homophone', 'She liked the film, and I did to.', ['to', 'too']),
  // whose / who's
  e('en', 'homophone', "Who's bag is this?", ["Who's", 'Whose']),

  // could of
  e('en', 'could-of', 'I could of finished earlier if you had told me.', ['could of', 'could have', "could've"]),
  e('en', 'could-of', 'You should of called me.', ['should of', 'should have', "should've"]),
  e('en', 'could-of', 'She must of forgotten about the meeting.', ['must of', 'must have', "must've"]),

  // Concordancia sujeto-verbo
  e('en', 'agreement', "He don't like coffee.", ["don't", "doesn't", 'does not']),
  e('en', 'agreement', 'She have two brothers.', ['have', 'has']),
  e('en', 'agreement', 'My friends was waiting for me outside.', ['was', 'were']),
  e('en', 'agreement', 'There is many reasons to be optimistic.', ['is', 'are']),
  e('en', 'agreement', 'The news are very bad today.', ['are', 'is']),
  e('en', 'agreement', 'Everybody know the answer to that question.', ['know', 'knows']),
  e('en', 'agreement-distance', 'Nowadays, everybody read the news on their phone.', ['read', 'reads']),
  e('en', 'agreement-distance', 'The list of items are on the table.', ['are', 'is']),
  e('en', 'agreement-distance', 'The results of the study shows a clear trend.', ['shows', 'show']),
  e('en', 'agreement-distance', 'One of my friends live in London.', ['live', 'lives']),
  e('en', 'agreement-distance', 'The teacher who taught us last year and the year before are retiring.', ['are', 'is']),

  // Tiempos verbales
  e('en', 'tense', 'I have seen him yesterday at the station.', ['have seen', 'saw']),
  e('en', 'tense', "She didn't went to school today.", ['went', 'go']),
  e('en', 'tense', 'I am living here since 2019.', ['am living', 'have been living', 'have lived']),
  e('en', 'tense', 'If I will see him, I will tell him.', ['will see', 'see']),
  e('en', 'tense', 'He has went to the store.', ['went', 'gone']),
  e('en', 'tense', 'Did you saw the email I sent?', ['saw', 'see']),
  e('en', 'tense', 'I look forward to hear from you.', ['hear', 'hearing']),
  e('en', 'tense', 'She can sings very well.', ['sings', 'sing']),
  e('en', 'tense', 'I seen that movie twice.', ['seen', 'saw', 'have seen']),

  // a / an y artículos que faltan
  e('en', 'article', 'It took me a hour to get there.', ['a', 'an']),
  e('en', 'article', 'She is an university student.', ['an', 'a']),
  e('en', 'article', 'He is a honest man.', ['a', 'an']),
  e('en', 'article-missing', 'I am student at the University of Madrid.', ['am student', 'am a student']),
  e('en', 'article-missing', 'She works as engineer in a big company.', ['as engineer', 'as an engineer']),
  e('en', 'article-missing', 'We went to cinema last night.', ['to cinema', 'to the cinema']),

  // Plurales con apóstrofo
  e('en', 'apostrophe', "We sell fresh apple's and orange's.", ["apple's", 'apples'], ["orange's", 'oranges']),
  e('en', 'apostrophe', "The dog's are barking again.", ["dog's", 'dogs']),
  e('en', 'apostrophe', "Both of my brother's live abroad.", ["brother's", 'brothers']),
  e('en', 'apostrophe', 'Lets meet at the station at five.', ['Lets', "Let's"]),
  e('en', 'apostrophe', 'I dont know what to do.', ['dont', "don't"]),
  e('en', 'apostrophe', 'Im not sure about that.', ['Im', "I'm"]),

  // Pasados y plurales irregulares
  e('en', 'irregular', 'Yesterday I goed to the supermarket.', ['goed', 'went']),
  e('en', 'irregular', 'She buyed a new phone last week.', ['buyed', 'bought']),
  e('en', 'irregular', 'He teached me how to swim.', ['teached', 'taught']),
  e('en', 'irregular', 'The childs are playing in the garden.', ['childs', 'children']),
  e('en', 'irregular', 'She gave me some good advices.', ['advices', 'advice']),
  e('en', 'irregular', 'I need more informations about the course.', ['informations', 'information']),

  // Preposiciones
  e('en', 'preposition', 'It depends of the weather.', ['of', 'on']),
  e('en', 'preposition', 'She is married with a doctor.', ['with', 'to']),
  e('en', 'preposition', 'I arrived to the airport at six.', ['to', 'at']),
  e('en', 'preposition', 'He is good in math.', ['in', 'at']),
  e('en', 'preposition', 'I am interested on this position.', ['on', 'in']),
  e('en', 'preposition', 'We discussed about the budget.', ['discussed about', 'discussed']),
  e('en', 'preposition', 'See you in Monday.', ['in', 'on']),

  // Errores típicos de hispanohablantes
  e('en', 'esl', 'I have 20 years and I study engineering.', ['have 20 years', 'am 20 years old', 'am 20']),
  e('en', 'esl', 'People is very friendly in this city.', ['is', 'are']),
  e('en', 'esl', 'Can you explain me the exercise?', ['explain me', 'explain to me']),
  e('en', 'esl', 'I am agree with you.', ['am agree', 'agree']),
  e('en', 'esl', 'Actually I am working in a bank, but next year I will change jobs.', ['Actually', 'Currently', 'At the moment', 'Right now']),
  e('en', 'esl', 'Is important to arrive on time.', ['Is important', 'It is important', "It's important"]),
  e('en', 'esl', "I don't know nothing about it.", ['nothing', 'anything']),
  e('en', 'esl', "I didn't see nobody at the office.", ['nobody', 'anybody', 'anyone']),
  e('en', 'esl', 'He has 30 years old.', ['has', 'is']),
  e('en', 'esl', 'She said me that she was tired.', ['said me', 'told me']),
  e('en', 'esl', 'I want that you come to my party.', ['want that you come', 'want you to come']),
  e('en', 'esl', 'I did a mistake in the report.', ['did', 'made']),
  e('en', 'esl', 'I have known him since five years.', ['since', 'for']),
  e('en', 'esl', 'She is more tall than me.', ['more tall', 'taller']),
  e('en', 'esl', 'This is the most easiest exercise.', ['most easiest', 'easiest']),
  e('en', 'esl', "I'm used to wake up early.", ['wake', 'waking']),

  // Comma splice
  e('en', 'comma-splice', 'I finished the report, I will send it tomorrow.', ['report, I', 'report; I', 'report. I', 'report, and I']),
  e('en', 'comma-splice', 'It was raining, we stayed at home.', ['raining, we', 'raining; we', 'raining. We', 'raining, so we']),

  // less / fewer
  e('en', 'less-fewer', 'There were less people at the concert than last year.', ['less', 'fewer']),
  e('en', 'less-fewer', 'We have less options than before.', ['less', 'fewer']),

  // Caso de los pronombres
  e('en', 'pronoun-case', 'Me and him went to the cinema.', ['Me and him', 'He and I']),
  e('en', 'pronoun-case', 'Between you and I, the project is behind schedule.', ['I', 'me']),
  e('en', 'pronoun-case', 'Her and me are good friends.', ['Her and me', 'She and I']),

  // Palabras repetidas
  e('en', 'repeated-word', 'I saw the the movie yesterday.', ['the the', 'the']),
  e('en', 'repeated-word', 'We need to to finish this today.', ['to to', 'to']),

  // Mayúsculas
  e('en', 'capitalization', 'i think we should meet on monday.', ['i', 'I'], ['monday', 'Monday']),
  e('en', 'capitalization', 'My sister lives in london.', ['london', 'London']),
  e('en', 'capitalization', 'We are going to spain in july.', ['spain', 'Spain'], ['july', 'July']),
  e('en', 'capitalization', 'He speaks english very well.', ['english', 'English']),
  e('en', 'capitalization', 'thank you for your help with the project.', ['thank', 'Thank']),

  // Typos corrientes
  e('en', 'spelling', 'Did you recieve my message?', ['recieve', 'receive']),
  e('en', 'spelling', 'I will definately be there.', ['definately', 'definitely']),
  e('en', 'spelling', 'Please keep the two files seperate.', ['seperate', 'separate']),
  e('en', 'spelling', 'The error occured during the update.', ['occured', 'occurred']),
  e('en', 'spelling', 'We need to accomodate more guests.', ['accomodate', 'accommodate']),
  e('en', 'spelling', 'It was a great oportunity for me.', ['oportunity', 'opportunity']),
  e('en', 'spelling', 'I will wait untill Friday.', ['untill', 'until']),
  e('en', 'spelling', 'The book wich I bought is very good.', ['wich', 'which']),
  e('en', 'spelling', 'I stayed at home becouse I was ill.', ['becouse', 'because']),
  e('en', 'spelling', 'I have alot of work to do this week.', ['alot', 'a lot']),
  e('en', 'spelling', 'The goverment announced new measures.', ['goverment', 'government']),
  e('en', 'spelling', 'I beleive we can finish on time.', ['beleive', 'believe']),

  // Wordiness
  e('en', 'wordiness', 'I am writing in order to ask for more information.', ['in order to', 'to']),
  e('en', 'wordiness', 'The flight was cancelled due to the fact that it was snowing.', ['due to the fact that', 'because']),
  e('en', 'wordiness', 'At this point in time, we cannot confirm the date.', ['At this point in time', 'Now', 'Currently', 'At present', 'At this point', 'At this time']),
  e('en', 'wordiness', 'The exam was very very difficult.', ['very very', 'very', 'extremely']),

  // Adverbio y puntuación
  e('en', 'adverb', 'He did good on the test.', ['good', 'well']),
  e('en', 'punctuation', 'However we decided to continue with the plan.', ['However', 'However,']),
  e('en', 'punctuation', 'For example the motor overheats after an hour.', ['For example', 'For example,']),
  e('en', 'punctuation', 'In fact we finished a week early.', ['In fact', 'In fact,']),
  e('en', 'punctuation', 'She said, that the lab was closed.', ['said, that', 'said that']),
  e('en', 'spacing', 'I bought apples ,oranges and pears.', [' ,', ', ']),
  e('en', 'spacing', 'See you  tomorrow at the office.', ['  ', ' ']),
];

// ═════════════════════════════ TEXTOS LIMPIOS ═════════════════════════════

const CLEAN: CleanCase[] = [
  // Correo profesional
  clean(
    'es',
    `Estimada señora García:

Le escribo para confirmar la reunión del próximo martes, 13 de enero, a las 10:30 en nuestras oficinas de la calle Alcalá. Asistirán también Iñaki Etxeberria, responsable de producto, y Marta Ruiz, del departamento financiero.

Adjunto el orden del día y el informe del último trimestre para que pueda revisarlos con antelación. Si necesita cambiar la hora o prefiere que la reunión sea por videollamada, dígamelo y lo organizo sin problema.

Quedo a su disposición para cualquier duda.

Un saludo cordial,
Tomás Aguirre`,
  ),
  // Texto académico
  clean(
    'es',
    `La Revolución Industrial transformó de manera profunda la organización del trabajo en Europa. Antes de la aparición de las fábricas, la mayor parte de la producción se realizaba en talleres familiares, donde el artesano controlaba todo el proceso. Con la mecanización, el trabajo se dividió en tareas simples y repetitivas, lo que aumentó la productividad, pero también redujo la autonomía de los obreros. Según varios historiadores, este cambio explica el nacimiento de los primeros sindicatos a mediados del siglo XIX. En este trabajo se analizan las condiciones laborales de la industria textil en Cataluña entre 1830 y 1870, a partir de fuentes municipales y de la prensa de la época.`,
  ),
  // Texto técnico con términos en inglés, URL y correo
  clean(
    'es',
    `Para desplegar el proyecto, primero hay que instalar las dependencias con \`npm install\` y después ejecutar \`npm run build\`. El frontend está hecho con React y Vite, y el backend es una API sencilla escrita en TypeScript. Cada vez que se hace un push a la rama principal de GitHub, se lanza un deploy automático en el servidor de pruebas. Si algo falla, revisa los logs y comprueba que las variables de entorno están bien configuradas. La documentación completa está en https://docs.ejemplo.com/guia y, si tienes dudas, puedes escribir a soporte@ejemplo.com.`,
  ),
  // Mensaje informal con emojis
  clean(
    'es',
    `¡Hola, Carmen! ¿Qué tal el fin de semana? Nosotros estuvimos en la sierra y nos hizo un tiempo estupendo 😊. Te escribo porque el sábado celebramos el cumpleaños de Pablo en casa y nos encantaría que vinieras. Empezamos sobre las 20:00, pero puedes venir cuando quieras. No hace falta que traigas nada, aunque si te apetece hacer esa tarta de queso tan rica, nadie se va a quejar 😄. Dime si puedes venir y si vienes sola o con Andrés, así calculo la comida. ¡Un abrazo muy fuerte!`,
  ),
  // Español con anglicismos habituales
  clean(
    'es',
    `Esta semana hemos recibido bastante feedback de los clientes sobre la nueva versión del software. En general, las valoraciones son positivas, aunque varios usuarios piden que el email de bienvenida sea más corto y más claro. El equipo de marketing propone lanzar una campaña en redes sociales a principios de marzo y preparar un pequeño vídeo de presentación. Por nuestra parte, vamos a revisar el diseño de la página de inicio y a corregir los errores que han aparecido en la aplicación móvil. El jueves a las 16:00 tendremos una reunión online para repartir las tareas y fijar las fechas.`,
  ),
  // Citas con comillas latinas y rectas, cifras
  clean(
    'es',
    `En su discurso, la rectora afirmó que «la universidad pública debe ser un lugar abierto a todos» y recordó que el número de becas ha crecido un 12 % en los últimos cinco años. Uno de los estudiantes le preguntó: "¿Y qué pasará con las residencias?". Ella respondió que el plan prevé construir dos edificios nuevos antes de 2028. Al terminar el acto, varios profesores comentaron que el mensaje había sido «claro y valiente», aunque otros echaron de menos más detalles sobre la financiación. El texto completo del discurso se publicará mañana en la web de la universidad.`,
  ),
  // Listas con números y guiones
  clean(
    'es',
    `Lista de tareas para la mudanza:

1. Llamar a la compañía de la luz y dar de baja el contrato.
2. Pedir cajas de cartón en el supermercado.
3. Avisar al casero con un mes de antelación.

Cosas que no podemos olvidar:

- Las llaves del trastero.
- Los papeles del coche y el contrato de alquiler.
- El cargador del portátil.

La furgoneta está reservada para el sábado 7 de febrero a las 9:00. Mi hermano Sergio vendrá a ayudarnos por la mañana y por la tarde montaremos los muebles del dormitorio.`,
  ),
  // Markdown ligero
  clean(
    'es',
    `# Notas de la reunión

**Fecha:** 3 de octubre de 2025
**Asistentes:** Elena Muñoz, Javier Ortega y Nuria Beltrán

## Acuerdos

Se aprueba el presupuesto del proyecto, que asciende a 4500 euros. Javier se encargará de contactar con los proveedores y Nuria preparará el calendario de entregas. La función \`calcularTotal\` se revisará antes del viernes, porque devuelve un valor incorrecto cuando el carrito está vacío.

## Próximos pasos

La siguiente reunión será el **lunes 12 de octubre** a las 11:00 en la sala B.`,
  ),
  // Narrativo
  clean(
    'es',
    `Cuando llegamos al pueblo, ya había anochecido. Las calles estaban vacías y solo se oía el ruido del río, que bajaba con fuerza después de las lluvias. Mi abuela nos esperaba en la puerta, con el delantal puesto y una sonrisa enorme. Nos abrazó uno por uno y nos hizo pasar a la cocina, donde la mesa estaba llena de comida. Durante la cena nos contó historias de cuando era joven, de las fiestas de agosto y de los inviernos en los que la nieve cubría los tejados. Aquella noche dormí mejor que en muchos meses.`,
  ),
  // Divulgación con siglas y cifras
  clean(
    'es',
    `La Organización Mundial de la Salud (OMS) recomienda realizar al menos 150 minutos de actividad física moderada a la semana. Sin embargo, según una encuesta publicada en 2023, solo el 40 % de los adultos españoles cumple esta recomendación. Los expertos señalan que el sedentarismo aumenta el riesgo de sufrir enfermedades cardiovasculares, diabetes y algunos tipos de cáncer. Caminar treinta minutos al día, subir por las escaleras o ir en bicicleta al trabajo son hábitos sencillos que mejoran la salud. Además, el ejercicio regular ayuda a dormir mejor y reduce el estrés.`,
  ),
  // Enunciado de una práctica
  clean(
    'es',
    `En esta práctica vamos a programar un robot móvil para que siga una línea negra pintada en el suelo. El robot dispone de dos sensores infrarrojos, situados en la parte delantera, y de dos motores de corriente continua. Cuando el sensor izquierdo detecta la línea, el robot debe girar ligeramente hacia la izquierda; cuando la detecta el derecho, debe girar hacia la derecha. El control se implementa en un microcontrolador mediante un regulador proporcional. Antes de empezar, comprueba que la batería está cargada y que los cables están bien conectados. La memoria se entrega el 21 de noviembre.`,
  ),
  // Carta de motivación
  clean(
    'es',
    `Me dirijo a ustedes para presentar mi candidatura al puesto de técnico de laboratorio que han publicado en su página web. Soy graduado en Química por la Universidad de Sevilla y he trabajado durante dos años en una empresa farmacéutica, donde me ocupaba del control de calidad. Me considero una persona organizada, responsable y con ganas de aprender. Además, tengo un nivel alto de inglés y experiencia con programas de análisis de datos. Les agradecería que tuvieran en cuenta mi solicitud y quedo a su disposición para una entrevista cuando lo consideren oportuno.`,
  ),
  // Español con nombres ingleses y siglas
  clean(
    'es',
    `El próximo curso participaremos en un proyecto europeo junto con la Universidad de Cork y el MIT. La coordinadora irlandesa, Siobhan Murphy, visitará Madrid en octubre para conocer el laboratorio, y el profesor William Carter dará una charla sobre inteligencia artificial aplicada a la medicina. El proyecto está financiado por la UE con 250 000 euros y durará tres años. Cada grupo tendrá que entregar un informe anual y publicar los datos en abierto. Si te interesa colaborar, escribe a Iñaki antes del 30 de septiembre.`,
  ),

  // Correo profesional en inglés
  clean(
    'en',
    `Dear Ms. Thompson,

Thank you for your email and for sending the updated contract. I have reviewed the document with our legal team, and we are happy with the changes you proposed in section 4. There is only one small point we would like to discuss: the delivery date of March 15 may be difficult for us to meet because of the public holidays.

Would you be available for a short call on Thursday at 3:00 p.m.? If that does not work, please suggest another time.

Best regards,
Daniel Harris`,
  ),
  // Texto académico
  clean(
    'en',
    `Climate change is one of the most serious challenges facing modern societies. Over the past century, the average global temperature has risen by about 1.1 degrees Celsius, largely because of the burning of fossil fuels. This increase has already led to more frequent heat waves, longer droughts, and rising sea levels. Although many governments have promised to reduce their emissions, progress has been slower than scientists recommend. This essay examines the main obstacles to effective climate policy and argues that international cooperation is essential. It also considers the role that individual citizens can play in reducing their own carbon footprint.`,
  ),
  // Texto técnico
  clean(
    'en',
    `To run the project locally, clone the repository from GitHub and install the dependencies with \`npm install\`. The frontend is built with React, and the backend exposes a small REST API written in TypeScript. Before you deploy, make sure that all the tests pass and that the environment variables are set correctly. If the build fails, check the logs for missing packages or syntax errors. You can find the full documentation at https://example.com/docs, and you can report bugs by sending an email to support@example.com.`,
  ),
  // Mensaje informal con emojis y nombres
  clean(
    'en',
    `Hi Siobhan! How was your trip to Edinburgh? I saw the photos you posted, and the castle looked amazing 😍. I wanted to ask if you are free next Saturday. Liam and I are having a small barbecue in the garden, and it would be great to see you. We are planning to start at around 2 p.m., but you can come whenever you like. You don't need to bring anything, although your famous chocolate cake is always welcome 😄. Let me know if you can make it!`,
  ),
  // Citas y cifras
  clean(
    'en',
    `In her opening speech, the director said that the museum "belongs to everyone who walks through its doors." She explained that the number of visitors had grown by 18% since 2021 and that a new wing would open next spring. When a journalist asked about ticket prices, she replied, "We want to keep them as low as possible." Several guests praised the speech afterward, although a few of them wished she had said more about funding. The full text will be published on the museum's website tomorrow morning.`,
  ),
  // Listas
  clean(
    'en',
    `Things to do before the trip:

1. Renew my passport at the post office.
2. Book a hotel near the train station.
3. Buy travel insurance.

What to pack:

- A warm jacket and comfortable shoes.
- The charger for my laptop.
- A copy of the hotel reservation.

Our flight leaves on Friday, June 5, at 7:45 a.m., so we need to be at the airport by 5:30. My sister Hannah will drive us there, and we will take a taxi on the way back.`,
  ),
  // Markdown ligero
  clean(
    'en',
    `# Meeting notes

**Date:** October 3, 2025
**Attendees:** Rachel Green, Tom Baker, and Priya Patel

## Decisions

The team approved the budget for the next quarter. Tom will contact the suppliers this week, and Priya will prepare a schedule for the deliveries. The \`calculateTotal\` function needs to be fixed before Friday because it returns the wrong value when the cart is empty.

## Next steps

The next meeting will take place on **Monday, October 12**, at 11:00 a.m. in room B.`,
  ),
  // Narrativo
  clean(
    'en',
    `When we finally reached the village, the sun had already set. The streets were empty, and the only sound was the river, which was running fast after the rain. My grandmother was waiting for us at the door with a huge smile on her face. She hugged each of us and led us into the kitchen, where the table was covered with food. During dinner, she told us stories about her childhood, the summer festivals, and the winters when snow covered every roof. That night, I slept better than I had in months.`,
  ),
  // Divulgación con siglas
  clean(
    'en',
    `The World Health Organization (WHO) recommends at least 150 minutes of moderate physical activity every week. However, according to a survey published in 2023, only 45% of adults in the United Kingdom meet this target. Experts warn that a lack of exercise increases the risk of heart disease, diabetes, and some types of cancer. Walking for thirty minutes a day, taking the stairs, or cycling to work are simple habits that improve our health. In addition, regular exercise helps people sleep better and reduces stress.`,
  ),
  // Carta de presentación
  clean(
    'en',
    `I am writing to apply for the position of junior data analyst advertised on your website. I recently graduated from the University of Leeds with a degree in mathematics, and I spent last summer working as an intern at a logistics company. During that time, I learned how to clean large datasets, build dashboards, and present my findings to people without a technical background. I am organized, curious, and eager to learn. I would welcome the opportunity to discuss my application with you, and I am available for an interview at any time.`,
  ),
  // Inglés con nombres españoles
  clean(
    'en',
    `Last week, our team in Madrid finished the first version of the mobile app. Iñaki García led the design work, and Lucía Fernández wrote most of the code for the login screen. We tested the app with twenty users, and the results were encouraging: most of them completed the registration in less than two minutes. There are still a few bugs to fix, especially on older Android phones. We plan to release the beta on November 20 and to collect feedback during the following month.`,
  ),

  // Documentos mezclados
  mixed(
    [
      'es',
      `Hola, equipo:

Os recuerdo que mañana tenemos la presentación con el cliente a las 12:00. Por favor, revisad las diapositivas esta tarde y avisadme si veis algún error. Yo llegaré un poco antes para preparar la sala y comprobar que el proyector funciona.`,
    ],
    [
      'en',
      `Hi John,

I am sending you the same message in English so that you can follow the plan. The presentation starts at noon, and we would like you to explain the technical part. Please let me know if you need anything from us before the meeting.`,
    ],
  ),
  mixed(
    [
      'en',
      `Abstract

This project describes the design of a low-cost robotic arm for educational purposes. The arm has four degrees of freedom and is controlled by a microcontroller that receives commands from a computer. We tested the prototype with a group of thirty students, and most of them were able to program simple movements in less than an hour.`,
    ],
    [
      'es',
      `Resumen

Este proyecto describe el diseño de un brazo robótico de bajo coste para uso educativo. El brazo tiene cuatro grados de libertad y está controlado por un microcontrolador que recibe órdenes desde un ordenador. Probamos el prototipo con un grupo de treinta estudiantes y la mayoría consiguió programar movimientos sencillos en menos de una hora.`,
    ],
  ),
  mixed(
    [
      'es',
      `Ayer leí un artículo muy interesante sobre la forma en que aprendemos idiomas. El autor defiende que es mejor estudiar un poco cada día que hacerlo muchas horas un solo día a la semana. Me gustó especialmente este párrafo:`,
    ],
    [
      'en',
      `Learning a language is not a race. It is a habit that you build slowly, and the most important thing is to keep going when you feel that you are not making progress.`,
    ],
    ['es', `Creo que tiene razón, porque a mí me pasó exactamente eso cuando empecé con el alemán.`],
  ),
  mixed(
    [
      'es',
      `## Instalación

Clona el repositorio y ejecuta \`npm install\` para descargar las dependencias. Después, copia el archivo \`.env.example\` y rellena tus claves. Para arrancar el servidor en modo desarrollo, usa \`npm run dev\`.`,
    ],
    [
      'en',
      `## Installation

Clone the repository and run \`npm install\` to download the dependencies. Then copy the \`.env.example\` file and fill in your keys. To start the server in development mode, use \`npm run dev\`.`,
    ],
  ),
  mixed(
    ['es', `Laura, te paso lo que me ha contestado el profesor de Dublín sobre la beca:`],
    [
      'en',
      `Thank you for your interest in our summer program. The deadline for applications is April 30, and you will need to send a copy of your transcript and a short letter explaining why you would like to join us.`,
    ],
    [
      'es',
      `Así que tenemos casi dos meses para prepararlo todo. Si quieres, quedamos el miércoles en la biblioteca y escribimos la carta juntas.`,
    ],
  ),
  mixed(
    [
      'en',
      `Our exchange students arrived on Monday, and they have already started their classes. To help them feel at home, we asked each of them to write a short introduction in their own language. This is what Pablo wrote:`,
    ],
    [
      'es',
      `Me llamo Pablo y soy de Zaragoza. Estudio ingeniería informática y me encanta el baloncesto. Este año quiero mejorar mi inglés y conocer a gente de otros países.`,
    ],
    ['en', `We will publish the rest of the introductions in the school newsletter next week.`],
  ),
];

export const corpus: Case[] = [...ES, ...EN, ...CLEAN];

export function isClean(c: Case): c is CleanCase {
  return 'clean' in c;
}
