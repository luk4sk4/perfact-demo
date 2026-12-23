# Investigar

La parte de investigación de [PERFACT](../README.md), en tu ordenador. Le haces una pregunta, busca los papers, lee cada uno y contesta frase a frase, con la **frase literal** de cada paper al margen y un clic para verla resaltada en su página del PDF.

Junta lo que mejor hace cada herramienta: la respuesta con citas de Elicit, el chat con el PDF de SciSpace, el recuento de sí o no de Consensus, el grafo de Connected Papers y las alertas de Semantic Scholar. Todas las llamadas a Claude van por tu sesión de Claude Code (tu suscripción): no hay clave de API.

## Qué hace

- **Reunir los papers antes** (por defecto): PERFACT busca y te enseña los papers que quiere leer, con el DOI de cada uno para copiarlo (o todos a la vez). Traes los PDF que puedas (abiertos de un clic, por la universidad o subiéndolos), añades papers tuyos por DOI, arXiv o URL, quitas los que no te interesan y pulsas «Hecho, analizar»: entonces los lee, con texto completo donde lo hay. La casilla «Reunir los papers antes» de Preguntar lo desactiva para analizar del tirón.
- **Tus papers**: los que añades y los que traes a texto completo quedan apuntados en la pregunta. Sus citas comprobadas llegan siempre al redactor, y tras cada análisis ves qué pasó con cada uno: en qué frases se cita, qué citas suyas no entraron, o por qué no dice nada de la pregunta (en una línea del lector).
- **Preguntar**: respuesta frase a frase. Cada frase lleva sus citas, y cada cita dice si sale del **texto completo** (con su página) o **solo del resumen**.
- **Citas comprobadas en código**: Claude devuelve la frase literal y PERFACT la busca letra a letra en el texto. La que no aparece tal cual se descarta. Otra pasada comprueba que la cita sostiene de verdad la frase.
- **Sí o no**: cuenta la postura de cada estudio y enseña señales de calidad que puedes comprobar (robot real, comparación con otros métodos, repeticiones, revisión por pares, código, citas).
- **PDF que faltan** (dentro de Biblioteca): lista los papers leídos solo por el resumen, ordenados por cuánto cambiaría la respuesta leerlos enteros, con enlace por la universidad y exportación a Zotero.
- **Reanálisis**: subes los PDF (o sincronizas Zotero), PERFACT los empareja con sus papers, relee solo lo nuevo y enseña qué ha cambiado. Después propone más papers desde las referencias.
- **Paper**: PDF con chat al lado. «Explicar una región» manda el recorte de una ecuación, tabla o figura y la explica símbolo a símbolo.
- **Tablas**: una fila por paper y una columna por cada cosa que quieras extraer, con su cita.
- **Llevar a mi texto**: pasa la respuesta al texto que estás escribiendo, con sus citas y sus referencias.
- **Grafo de citas** (dentro de Biblioteca), con el DOI de cada uno en la ficha y en la lista (y «Copiar los DOI de la lista»), y **alertas** de papers nuevos.
- **Fuentes para lo que escribes** (en *Escribir*, pestaña *Fuentes*): saca la tesis y las afirmaciones del texto que piden fuente, busca papers a favor y en contra de cada una con su frase literal y propone la cita autor-año y su referencia (APA, BibTeX, RIS).

## Arrancar

Como todo PERFACT: ver el [README](../README.md#instalarlo). La primera vez descarga el modelo de embeddings (unos 70 MB) a `data/models`.

## Dónde se guarda todo

En `data/` (fuera de git): `perfact.db` (SQLite), `pdfs/`, `crops/` y `models/`. Para llevarlo a otra carpeta, define `PERFACT_DATA`. Borrar `data/` deja PERFACT como recién instalado.

## Cómo funciona

```
pregunta → plan (Claude) → búsqueda (OpenAlex + arXiv + tu biblioteca) → orden por embeddings locales
        → [reunir: se para (estado `collecting`) hasta que pulsas «Hecho»; traes PDF, añades o quitas papers]
        → leer cada paper (una llamada por paper, con frase literal)
        → comprobar cada frase contra el texto (código)
        → redactar (frases atadas a citas) → comprobar que la cita sostiene la frase
        → consenso, calidad, textos que faltan y diferencias con el análisis anterior (código)
```

- `research/src/perfact/`: `llm.py` (Claude Code headless con caché y límites), `quotes.py` (comprobación literal), `pdf.py` (PyMuPDF: texto con la posición de cada palabra), `embed.py` (fastembed + FTS5), `sources.py` (OpenAlex, arXiv, Crossref, Semantic Scholar), `analysis.py` (la cadena de arriba), `tables.py`, `chat.py`, `graph.py`, `alerts.py`, `zotero.py`, `app.py` (API).
- `web/`: React + Vite + Tailwind. El sistema de diseño está en `web/src/index.css`.

La espera para reunir los papers es un estado de la base de datos, no una tarea en memoria: sobrevive a cerrar PERFACT, y los PDF que llegan mientras tanto no lanzan ningún reanálisis (todavía no hay nada leído). El plan y la búsqueda quedan guardados en la pregunta, así que «Hecho» no los repite. API: `POST /api/questions` con `collect` (true por defecto), `POST /api/questions/{id}/start`, `POST /api/questions/{id}/papers` (`identifier` o `paper_id`), `DELETE /api/questions/{id}/papers/{paper_id}` y `question_id` en `POST /api/papers/upload`.

Cada respuesta de Claude se guarda por el hash de lo que se le preguntó: reanalizar solo paga los papers cuyo texto ha cambiado. Hay un tope de llamadas por hora (Ajustes) y, si la suscripción llega a su límite, PERFACT se pausa hasta la hora que indique Claude.

## Traer los PDF de una lista de referencias

`research/src/perfact/fetch_papers.py` lee un documento (`.docx`, `.pdf`, `.txt`, `.md`, `.bib`, `.csv`), saca sus DOI y enlaces
de arXiv y descarga los PDF que estén en abierto (arXiv, Unpaywall, OpenAlex, Semantic Scholar):

```powershell
uv run --project research perfact-papers referencias.docx -o papers                      # solo descargar
uv run --project research perfact-papers referencias.docx -o papers --perfact              # y dárselos a PERFACT, que los empareja
uv run --project research perfact-papers referencias.docx -o papers --perfact --question 3 # y meterlos en la pregunta 3 mientras reúne papers
```

- `--email` es opcional: solo lo pide Unpaywall como contacto (sin cuenta). Sin él se salta Unpaywall y el resto
  sigue buscando.
- PERFACT usa la misma búsqueda: si un paper no tiene PDF abierto conocido pero sí DOI, «Buscar PDF abierto» y
  *Buscar fuentes* (en Escribir) preguntan también a Unpaywall (si pones el correo en Ajustes) y a Semantic Scholar,
  Europe PMC y OpenAIRE.

## Ajustes que conviene mirar

- **Acceso por la universidad**: pega el prefijo del proxy de tu biblioteca si lo tiene. Si no publica uno, con la VPN de la universidad el enlace directo ya funciona.
- **Clave de OpenAlex** (gratis): sin clave hay cuota para unas 30 preguntas al día.
- **Zotero**: con Zotero abierto, «Enviar a Zotero» funciona sin más. Para sincronizar los PDF hay que activar en Zotero → Ajustes → Avanzado «Permitir que otras aplicaciones de este equipo se comuniquen con Zotero».

## Decisiones

- **SQLite + FTS5 + vectores en numpy**, no Postgres con pgvector: es una app local de un solo usuario y así no hace falta Docker ni un servidor de base de datos.
- **PyMuPDF**, no GROBID: GROBID necesita Docker o Linux. PyMuPDF da la posición de cada palabra, que es lo que permite resaltar la cita. Su licencia es AGPL, y por eso PERFACT también lo es.
- **Embeddings locales** (`bge-small-en-v1.5`, en inglés): la pregunta se traduce al inglés antes de buscar.
- **Sin coincidencia aproximada** al comprobar citas: o la frase está, o se descarta.

## Fuentes para un texto (API)

`/api/writing/`: `POST analyze {text, thesis?}` → `{run_id}`; `GET runs/{id}` (estado y resultado, se consulta cada segundo); `POST references {paper_ids, format: bibtex|ris|apa}`; `GET status`.

- Una llamada extrae la tesis y hasta `writing_max_claims` afirmaciones (Ajustes, 8 por defecto), agrupadas por tema. Se busca y se lee cada paper **una vez por tema** (`writing_papers_per_topic`, 20 por defecto y 25 como mucho, en Ajustes), no por frase; cada cita pasa por la misma comprobación literal que las respuestas, y otra llamada por cada 20 citas revisa la postura (apoya, contradice, matiza). Se enseñan hasta 12 citas por afirmación.
- Lo encontrado se guarda **por frase**: al editar el texto solo se pagan las frases nuevas o cambiadas, más la llamada de extraer. El mismo texto dos veces no gasta nada.
- Medido el 2026-12-22 con cuatro frases en dos temas y 20 papers por tema: 40 papers leídos, 46 llamadas y 125 s (50 de ellos bajando PDF).
- Medido el 2026-12-17 con un párrafo de tres frases sobre sim-to-real: 12 llamadas (1 + 10 lecturas + 1) y 38 s; cambiando solo la tesis, 7 llamadas y 26 s.
