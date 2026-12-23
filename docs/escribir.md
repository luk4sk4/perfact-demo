# Escribir

La parte de escritura de [PERFACT](../README.md).

Corrector de gramática, ortografía y estilo para **inglés y español**, pensado para usarlo a
diario en lugar de Grammarly: escribes o pegas, subraya los fallos, haces clic y aceptas.
Lo que las reglas no ven lo encuentra Claude, que además reescribe lo que le pidas.

- **Revisa mientras escribes** en los dos idiomas, también mezclados en el mismo documento.
- **Pocos falsos avisos**: no marca URLs, código, siglas, nombres de herramientas ni palabras
  del otro idioma, y las reglas de estilo más quisquillosas solo salen en el modo exigente.
- **Textos largos**: decenas de miles de palabras sin que el editor se arrastre.
- **Revisión a fondo con IA**: concordancias a distancia, falsos amigos, frases calcadas del
  otro idioma… como sugerencias normales, con su explicación en español.
- **Reescritura con IA** de la selección o de todo el texto, enseñando qué cambia, o **tres
  versiones a la vez** (estándar, sencilla y formal) para elegir.
- **Sinónimos** al seleccionar una palabra, del tesauro de LibreOffice: al instante y sin conexión.
- **Varios textos**, cada uno con su título, sus fuentes, sus referencias y sus versiones anteriores.
- **Formato** con Markdown (negrita, listas, apartados, enlaces), buscar y reemplazar, meta de palabras y modo concentración.
- **Exportar a Word, PDF o Markdown**, con las referencias al final.
- **Huecos para rellenar luego** (`##` o `##nota##`), que no se te olvidan.
- **Fuentes**: la tesis y las afirmaciones que piden fuente, papers y datos oficiales a favor y en contra con su
  frase literal o su valor, y la cita (APA o IEEE) que se inserta con un clic.
- La IA va siempre por **tu suscripción de Claude** (Claude Code, `claude -p`), nunca por la API de pago.

## Arrancar

Como todo PERFACT: ver el [README](../README.md#arrancar). `npm run eval` mide la detección (más abajo).

### Sinónimos

`npm run dev` descarga la primera vez los tesauros de LibreOffice (unos 21 MB, de
[LibreOffice/dictionaries](https://github.com/LibreOffice/dictionaries)) a `.thesaurus/`:
OpenThesaurus-ES (LGPL) para el español y WordNet para el inglés, los mismos que enseña
LanguageTool en su panel de sinónimos. También a mano con `npm run thesaurus`. Sin ellos todo
funciona igual, salvo los sinónimos.

### LanguageTool en tu equipo (recomendado)

Por defecto PERFACT usa la API pública gratuita de LanguageTool: funciona, pero el texto sale a
sus servidores y tiene límites (20 peticiones y 75 KB por minuto), así que un texto largo se
revisa por partes. Para quitar las dos cosas:

```bash
npm run lt              # descarga LanguageTool (~250 MB, una vez) y lo arranca en :8010
```

Hace falta Java 17 o posterior. No hay que configurar nada: PERFACT usa el servidor local
cuando está arrancado y vuelve a la API pública cuando no; una vez instalado, `npm run dev`
lo arranca solo. En Ajustes se ve cuál se está usando.

## Cómo se usa

- **Clic en un subrayado**: tarjeta con la corrección, la explicación y, si la regla la tiene,
  un enlace para saber más. *Ignorar* la oculta, *Añadir al diccionario* deja de marcar esa
  palabra y *Desactivar regla* deja de avisar de esa regla en cualquier texto (todo se puede
  deshacer en *Ajustes y diccionario*).
- **Teclado**: `F8` / `Mayús+F8` saltan a la sugerencia siguiente o anterior, `Ctrl+Intro`
  acepta la abierta y pasa a la siguiente, `Esc` cierra. `Ctrl+Z` deshace cualquier corrección.
- **Aplicar N correcciones claras**: aplica de golpe solo las que tienen una única propuesta
  (un solo paso de deshacer).
- **Seleccionar texto**: aparece una barra con *Corregir*, *Más natural*, *Más corto* y *Otra
  cosa…* (instrucción libre). El resultado enseña lo que se quita y lo que se añade; *Otra
  versión* pide una distinta de las anteriores. *3 versiones* pide a la vez una estándar, una
  sencilla y una formal, cada una con sus cambios marcados y su botón *Usar esta*.
- **Doble clic en una palabra**: sus sinónimos agrupados por sentido (del plural o el femenino
  busca la forma de diccionario y los devuelve en la misma forma: *problemas* → *dificultades*).
  Un clic la sustituye; *Ver versiones de la frase* pasa a reescribir la frase entera.
- **Huecos**: escribe `##` (o `##poner la cifra##`) donde falte algo; sale como aviso *Hueco
  por rellenar* hasta que lo rellenes.
- **Tus textos** (arriba a la izquierda): crear uno, abrir un `.md` o `.txt` y cambiar entre ellos. En el menú «…»:
  *Versiones anteriores* (una cada diez minutos mientras escribes, y siempre antes de vaciar o recuperar), *Vaciar* y *Eliminar*.
- **Formato**: `Ctrl+B`, `Ctrl+I`, `Ctrl+K` (enlace), `Ctrl+Mayús+1` / `2` (apartados), `Ctrl+Mayús+7` / `8` (listas), `Ctrl+F` (buscar y reemplazar).
- **Citar** (barra de formato): busca en tu biblioteca y pone la cita donde está el cursor.
- **Exportar**: Word (`.docx`), PDF (el diálogo de imprimir del navegador) o Markdown; el título encabeza el documento y la
  lista de referencias va al final. El pie dice si el texto está *Guardado*.
- Desde una respuesta de *Preguntar*, *Llevar a mi texto* la añade al final del texto abierto con sus citas y sus referencias.
- **Revisar a fondo**: en la pestaña Sugerencias; revisa la selección o todo el texto.
- **Fuentes**: *Buscar fuentes* saca la **tesis** (editable: *Buscar con esta tesis*) y las frases que piden fuente, y para
  cada una enseña papers **a favor**, **en contra** o que **matizan**, con la frase literal del paper (texto completo con
  página, o solo el resumen), y para las cifras el dato oficial (Eurostat, INE, OCDE, Banco Mundial…) más reciente. `F9`
  salta a la siguiente. Si nada la apoya, dice *Sin fuente encontrada*: nunca inventa una. Si las fuentes no contienen la cifra
  concreta de tu frase, lo avisa. *Insertar cita* la pone antes del punto final; si hay fuentes en contra, el botón principal es
  *Citar las dos posturas* («Chi et al., 2023; pero véase Lee, 2024»), e *Insertar las citas claras* deja fuera las discutidas.
  Las referencias van en APA o IEEE: copiar, añadir al texto o exportar en BibTeX. Una referencia que ya no se cita se señala, y lo que hayas
  escrito a mano en la lista del texto se respeta.
  Volver a buscar tras editar solo paga las frases cambiadas, y una búsqueda a medias sigue al recargar la página.
- **Modo exigente** (Ajustes): para textos formales, avisa además de frases de más de 40
  palabras y de fórmulas de relleno («a día de hoy», «llevar a cabo», *each and every*…), y de
  palabras repetidas a más distancia (20 palabras en vez de 8).
- En **móvil** el panel es una hoja inferior y la barra de abajo salta entre sugerencias.

Los subrayados distinguen la categoría por el trazo: **Corrección** (rojo, continuo:
ortografía, gramática, puntuación), **Claridad** (gris, a rayas), **Estilo** (gris, punteado)
y **Tono** (gris, doble). El azul es de las fuentes: recto, con apoyo; ondulado, discutida o con
matices; doble, en contra; a rayas grises, sin fuente. Un hilo une la frase con su nota al margen. La nota de 0 a 100 baja según los fallos por cada 100 palabras.

## Cómo está hecho

| Pieza | Qué hace | Referencia |
|---|---|---|
| **Editor** (`web/src/write/Editor.tsx`) | CodeMirror 6 con Markdown a la vista: solo pinta lo visible, los subrayados son decoraciones que se recolocan solas al editar, historial de deshacer propio, teclados móviles e IME | [codemirror.net](https://codemirror.net/docs/guide/), [cómo lo hace Grammarly](https://www.grammarly.com/blog/engineering/how-suggestions-work-grammarly-editor/) |
| **Varios textos** (`docs.ts`, `lib.ts`) | Una lista en `localStorage` y las piezas de cada texto aparte. Lo que se lee se valida: un guardado estropeado se descarta sin romper la página. El evento `storage` mantiene iguales dos pestañas, y `sync.ts` dos navegadores, a través de la base | — |
| **Exportar a Word** (`docx.ts`) | El Markdown se convierte en un árbol y cada nodo, en un párrafo de Word con sus estilos de verdad. Se descarga solo al usarlo | [docx](https://docx.js.org), [mdast](https://github.com/syntax-tree/mdast-util-from-markdown) |
| **Tarjeta flotante** | Floating UI la ancla a la palabra y la mantiene dentro de la pantalla | [floating-ui.com](https://floating-ui.com) |
| **Revisión por párrafos** (`server/languagetool.ts`) | Cada párrafo se etiqueta EN o ES y se guarda en caché: al editar, solo se vuelve a pedir el párrafo cambiado. Los que faltan se piden por lotes y, con la API pública, sin pasarse de su cuota (lo ya revisado se entrega mientras tanto) | [API de LanguageTool](https://languagetool.org/http-api/) |
| **Filtro de ruido** (`server/rules.ts`) | Descarta tipografía de imprenta, signos sin pareja, avisos dentro de URLs, correos, `código`, rutas y @menciones, identificadores y siglas, y las palabras que el diccionario del otro idioma sí conoce. Clasifica cada aviso en una de las cuatro categorías con un rótulo en español | Medido con `npm run eval` |
| **Reglas propias** (`server/custom.ts`) | Patrones `PERFACT_*` para fallos frecuentes que LanguageTool deja pasar: pleonasmos, «más mejor», «preveer», imperativos («callaros»), *their going*, *I have 25 years*, *the news are*, preposiciones calcadas del español, comas de conectores («No obstante,», *For example,*) y de más («pienso que, es»), huecos `##` y palabras repetidas (proponiendo sinónimos)… Cada una con guardas para no saltar en frases correctas; si pisan un aviso de LanguageTool, gana la propia | Medido con `npm run eval` |
| **Revisión a fondo** (`server/deepcheck.ts`) | Claude lee el texto por trozos y devuelve «cita exacta → arreglo → por qué». Cada hallazgo se sitúa en el texto y se reduce a las palabras que cambian; lo que no se puede situar con certeza se descarta. Si coincide con un aviso de las reglas, se queda el de las reglas | — |
| **Sinónimos** (`server/thesaurus.ts`, `Synonyms.tsx`) | Tesauros de LibreOffice en formato MyThes: se indexa dónde empieza cada entrada y solo se trocea la que se pide. En inglés se quitan hiperónimos y antónimos de WordNet | [panel de LanguageTool](https://languagetool.org), [MyThes](https://github.com/LibreOffice/dictionaries) |
| **Reescritura** (`server/rewrite.ts`) | La selección va con el texto de alrededor como contexto; el resultado se compara con el original palabra a palabra. Las tres versiones son tres peticiones en paralelo | [jsdiff](https://github.com/kpdecker/jsdiff) |
| **Fuentes** (`Sources.tsx`, `research.ts`, `refs.ts`) | Llama a `/api/writing/` (Node la pasa a Python, ver [investigar.md](investigar.md)) y consulta cada segundo cómo va. La cita se sitúa buscando la frase analizada en el texto actual, así sobrevive a ediciones en otras partes | [scite](https://scite.ai) (a favor / en contra con su frase), [Consensus](https://consensus.app), Jenni y Paperpal (citar con un clic y lista de referencias) |
| **Claude Code** (`server/claude.ts`) | Lanza `claude -p` sin herramientas, sin MCP, sin hooks y sin tu `CLAUDE.md`, desde una carpeta vacía, y quita `ANTHROPIC_API_KEY` del entorno para que nunca facture por API | [modo no interactivo](https://code.claude.com/docs/en/headless) |

### Medir la detección

`eval/corpus.ts` tiene frases con errores reales en los dos idiomas (con su corrección
esperada) y textos limpios donde cualquier aviso es un falso positivo. `npm run eval` los pasa
por el mismo código que usa la app y da el porcentaje de errores detectados, el de arreglos
correctos y los falsos avisos por cada 1000 palabras. Antes de tocar `server/rules.ts` o
`server/custom.ts`, mide. `--ai` añade la revisión a fondo (gasta cuota) y `--picky` el modo exigente.

Con la API pública de LanguageTool, 248 frases con error y 30 textos limpios (2700 palabras), medido el 2026-12-14:

| | Errores detectados (ES / EN) | Con el arreglo correcto (ES / EN) | Falsos avisos por 1000 palabras |
|---|---|---|---|
| Prototipo original | 78 % / 73 % | 72 % / 68 % | 14,4 |
| Reglas (lo que ves al escribir) | 84 % / 91 % | 80 % / 88 % | 0 |
| Reglas + revisión a fondo | 99 % / 100 % | 95 % / 97 % | 0,7 |

Con el servidor local (LanguageTool 6.6) las reglas dan 81 % / 91 % y 0 falsos avisos (también el
2026-12-16, con 255 frases tras añadir siete de comas), y el
corpus entero se revisa en 1 s: la API pública lleva reglas de español algo más nuevas que la
última versión descargable.

Son cifras sobre este corpus, y las reglas propias se escribieron mirando sus fallos: en textos
reales el porcentaje de las reglas será algo menor. Sirven para comparar un cambio con el anterior.

## Configuración (`.env`, todo opcional)

- **IA**: solo hace falta tener [Claude Code](https://code.claude.com) instalado y con la sesión
  de claude.ai iniciada (`claude` → `/login`). Cada reescritura o revisión a fondo gasta de la
  cuota de tu plan. `CLAUDE_BIN` (ruta de `claude` si no está en el PATH) y `CLAUDE_MODEL`
  (por defecto `sonnet`: responde en un par de segundos y gasta menos cuota).
  Sin Claude Code, la revisión con reglas funciona igual y la pestaña de IA lo avisa.
- **LanguageTool**: `LT_URL` para apuntar a otro servidor (por ejemplo, uno en Docker:
  `docker run -d -p 8010:8010 erikvl87/languagetool` y `LT_URL=http://localhost:8010/v2`).
  `LT_USERNAME` y `LT_API_KEY` si tienes LanguageTool Premium. `LT_PORT` cambia el 8010.
- **Red**: la API solo escucha en `127.0.0.1` y rechaza peticiones de otros orígenes, porque
  usa tu sesión de Claude. `HOST=0.0.0.0` la abre a tu red (no lo hagas en una red que no controles).

## Privacidad

- El texto se guarda en tu navegador (`localStorage`) y en la base de tu PERFACT. Exportar y los sinónimos no lo sacan del equipo.
- Para revisarlo se envía a LanguageTool: a sus servidores con la API pública, o a ningún sitio
  con `npm run lt`.
- Solo cuando pides una reescritura o una revisión a fondo, ese fragmento (y un poco del texto
  de alrededor como contexto) se envía a Anthropic a través de tu Claude Code.

## Límites conocidos

- Las explicaciones de las reglas vienen de LanguageTool en el idioma del texto: las de un
  texto en inglés están en inglés. Las de la IA están siempre en español.
- Las reglas solas no llegan a todo (por ejemplo *everybody read it*); para eso está la
  revisión a fondo, que es bajo demanda porque gasta cuota de tu plan.
- Si deshaces (`Ctrl+Z`) una corrección que venía de la revisión a fondo, ese aviso no vuelve a
  salir hasta que pulses otra vez *Revisar a fondo* (es instantáneo: el resultado está en caché).
- Es Markdown a la vista: las marcas (`**`, `#`) se ven mientras escribes y desaparecen al exportar. Sin imágenes ni tablas en Word.
- Los textos están en `data/perfact.db`: si se pierde el disco, se pierden. Exporta los que te importen.
- Los sinónimos son de diccionario: no saben de concordancia (*las ventas* → *las traspasos*) y
  en móvil todavía no salen (allí no hay tarjeta flotante sobre la selección).
- La coma entre un sujeto largo y su verbo («Los alumnos de primero, tienen…») no la ve ninguna regla.
