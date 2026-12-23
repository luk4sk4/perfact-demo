# PERFACT: código y demo

Un editor en español e inglés que corrige, reescribe y busca las fuentes de lo que escribes: papers y datos oficiales a favor y en contra de cada frase, con su cita literal. Funciona en tu ordenador. Aquí está el código para instalarlo, con una demo que se prueba en el navegador.

**[Probar la demo](https://luk4sk4.github.io/perfact-demo/)** · **[Abrirla a pantalla completa](https://luk4sk4.github.io/perfact-demo/app/)** · **[Instalarlo](#instalarlo)**

![Un texto con sus fuentes: cada frase subrayada según tenga apoyo, discusión o fuentes en contra](demo/site/img/escribir.webp)

| Preguntar | Leer un paper | Tablas | Grafo | Móvil |
|---|---|---|---|---|
| ![Respuesta frase a frase con sus citas al margen](demo/site/img/pregunta.webp) | ![Un PDF con el chat al lado](demo/site/img/paper.webp) | ![Una tabla con lo que dice cada paper](demo/site/img/tabla.webp) | ![Papers relacionados](demo/site/img/grafo.webp) | ![Las fuentes en el móvil](demo/site/img/movil.webp) |

## Qué hace

- **Fuentes para tu texto.** Encuentra las frases que piden fuente y enseña papers a favor, en contra o con matices, y el dato oficial más reciente si la frase lleva una cifra. La cita se inserta con un clic, en APA o IEEE.
- **Citas comprobadas en código.** La IA propone la frase del paper y PERFACT la busca letra a letra en el texto. Si no aparece tal cual, la descarta.
- **Corrección mientras escribes**, con LanguageTool y reglas propias, y reescritura con IA que enseña qué cambia.
- **Preguntas de investigación** contestadas frase a frase, con la página del PDF de donde sale cada una.
- **Biblioteca**: PDF con chat al lado, tablas, grafo de citas, alertas y Zotero.
- **Exporta** a Word, PDF o Markdown, con las referencias al final.

## Instalarlo

En Windows, en PowerShell:

```powershell
irm https://raw.githubusercontent.com/luk4sk4/perfact-demo/main/install.ps1 | iex
```

En macOS o Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/luk4sk4/perfact-demo/main/install.sh | bash
```

Lo descarga en `PERFACT`, dentro de tu carpeta de usuario, e instala lo que falte: [uv](https://docs.astral.sh/uv/) (que trae Python), Node y [Claude Code](https://claude.com/claude-code). No pide permisos de administrador. La misma línea lo pone al día sin tocar tus textos ni tus papers.

Para abrirlo otra vez: doble clic en `PERFACT.cmd` en Windows, `~/PERFACT/start.sh` en macOS y Linux.

La IA usa tu suscripción de Claude, sin clave de API: ejecuta `claude auth login` una vez. Sin ella funcionan el corrector, los sinónimos y la biblioteca.

<details>
<summary>A mano, con git</summary>

Hacen falta uv, Node 22.12 o superior y, para la IA, Claude Code.

```bash
git clone https://github.com/luk4sk4/perfact-demo.git
cd perfact-demo
./start.sh          # en Windows: PERFACT.cmd
```

</details>

## Qué hay

| Carpeta | Contenido |
|---|---|
| `web/` | La interfaz: React, Vite, Tailwind y CodeMirror |
| `server/` | La escritura: corrector, reescritura y sinónimos (Node). [Cómo está hecha](docs/escribir.md) |
| `research/` | La investigación: búsqueda, PDF, citas y datos (Python). [Cómo está hecha](docs/investigar.md) |
| `demo/` | La portada, el servidor simulado y los papers inventados |
| `e2e/`, `eval/` | Pruebas en navegador y medida del corrector |

```
navegador ──► Node (server/, :8787) ── corrector, reescritura, sinónimos
                     └─ lo demás ──► Python (research/, :8471): papers, preguntas, fuentes
```

## Cómo funciona la demo

GitHub Pages solo sirve archivos, así que `demo/mock.ts` contesta dentro de la página a lo que la interfaz le pide al servidor:

| Pieza | Instalado | En la demo |
|---|---|---|
| Interfaz | La misma | La misma |
| Reglas de estilo | Propias y LanguageTool | Solo las propias y unas pocas faltas |
| Papers y datos | OpenAlex, arXiv, Crossref, Semantic Scholar y series oficiales de DBnomics | Inventados |
| Respuestas de la IA | Claude, con tu cuenta | Preparadas para el texto y la pregunta de ejemplo |

## Datos

Los papers, sus autores, la encuesta y las respuestas de la demo son inventados: nadie ha medido cuánto crece la albahaca si le lees. La política de seguridad de la demo (`connect-src 'self' data: blob:`) le impide conectarse a otro servidor, y lo que escribas se queda en tu navegador.

Instalado, tus textos y tus papers están en `data/`, en tu ordenador. Salen de él tres cosas: las búsquedas, a los catálogos de papers y datos; los fragmentos que lee la IA, a Anthropic por tu sesión de Claude; y el texto que se corrige, a la API pública de LanguageTool, salvo que [lo instales en tu equipo](docs/escribir.md#languagetool-en-tu-equipo-recomendado) con `npm run lt`.

PERFACT solo descarga PDF que estén en abierto.

## Probarlo en local

```bash
npm ci
npm run demo && node demo/serve.mjs   # la demo, en http://localhost:4184
npm run verify                        # tipos, pruebas de Node y de Python, build y navegador
npm run test:demo                     # la demo, en navegador
```

## Licencia

[AGPL-3.0](LICENSE): puedes usarlo, cambiarlo y compartirlo; si publicas una versión tuya, o la ofreces por internet, comparte también su código. Es la licencia de [PyMuPDF](https://pymupdf.readthedocs.io), que PERFACT usa para leer los PDF.

Las dependencias conservan las suyas. Besley y Libre Franklin tienen licencia SIL Open Font. LanguageTool y los tesauros se descargan aparte, con sus propias licencias.
