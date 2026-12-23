import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { stream } from 'hono/streaming';
import type { CheckRequest, DeepCheckEvent, DeepCheckRequest, Health, RewriteEvent, RewriteRequest, SynonymsRequest, Tone } from '../shared/types';

try {
  process.loadEnvFile(); // .env opcional
} catch {}

// Importamos después de cargar .env para que lean LT_URL, CLAUDE_MODEL…
const { check, LtError, ltInfo } = await import('./languagetool');
const { claudeAvailable, friendlyError } = await import('./claude');
const { rewrite } = await import('./rewrite');
const { deepCheck } = await import('./deepcheck');
const { synonyms } = await import('./thesaurus');
const { knownHost, LOOPBACK, PUBLIC_HOST, toResearch, RESEARCH_URL } = await import('./research');
const { Attempts, checkPassword, loginPage, newSession, safeNext, SESSION_SECONDS, stored, validSession } = await import('./auth');

const MAX_CHARS = 200_000;
const MAX_AI_CHARS = 20_000;
const MAX_DEEP_CHARS = 60_000;
const TONES: Tone[] = ['improve', 'fluent', 'formal', 'friendly', 'shorter', 'clearer', 'translate', 'custom'];

const hostname = process.env.HOST ?? '127.0.0.1';

const app = new Hono();

// Las rutas de escritura que atiende este servidor; el resto de /api va a investigación (Python).
const WRITING = new Set(['/api/health', '/api/check', '/api/synonyms', '/api/rewrite', '/api/deep-check']);

// Solo se atiende a este ordenador por su nombre. Sin esto, una web ajena podría apuntar su dominio a
// 127.0.0.1 («DNS rebinding») y leer la biblioteca y las preguntas como si fuera la propia PERFACT.
// Quien abre el servidor a su red con HOST decide él qué nombres valen.
app.use('*', async (c, next) => {
  if (LOOPBACK.test(hostname) && !knownHost(c.req.header('host') ?? ''))
    return c.json({ error: 'PERFACT solo atiende en este ordenador.', detail: 'PERFACT solo atiende en este ordenador.' }, 403);
  return next();
});

// ---------- contraseña ----------
// Obligatoria en cuanto PERFACT se puede abrir desde otro equipo; en el tuyo, solo si la has puesto.
const COOKIE = 'perfact';
const reachable = PUBLIC_HOST !== '' || !LOOPBACK.test(hostname);
const attempts = new Attempts();
const sameSite = (c: Context) => {
  const origin = c.req.header('origin');
  return !!origin && URL.canParse(origin) && new URL(origin).host === c.req.header('host');
};

app.post('/login', async (c) => {
  const pass = stored();
  if (!pass) return c.redirect('/', 303);
  if (!sameSite(c)) return c.text('Origen no permitido.', 403);
  const form = await c.req.parseBody();
  const next = safeNext(form.next);
  if (!attempts.take()) return c.html(loginPage(next, 'Demasiados intentos. Espera un cuarto de hora.'), 429);
  if (typeof form.password !== 'string' || !(await checkPassword(form.password.slice(0, 1000), pass)))
    return c.html(loginPage(next, 'No es esa contraseña.'), 401);
  attempts.clear();
  const secure = c.req.header('host')?.toLowerCase() === PUBLIC_HOST;
  setCookie(c, COOKIE, newSession(pass), { httpOnly: true, secure, sameSite: 'Lax', path: '/', maxAge: SESSION_SECONDS });
  return c.redirect(next, 303);
});

app.use('*', async (c, next) => {
  if (c.req.path === '/favicon.svg') return next();
  const pass = stored();
  if (!pass && reachable) {
    const error = 'Falta la contraseña de PERFACT. Ponla en el equipo donde está, con «npm run password».';
    return c.json({ error, detail: error }, 503);
  }
  if (!pass || validSession(getCookie(c, COOKIE), pass)) return next();
  if (c.req.path.startsWith('/api/')) return c.json({ error: 'Vuelve a entrar en PERFACT.', detail: 'Vuelve a entrar en PERFACT.' }, 401);
  c.header('Cache-Control', 'no-store');
  return c.html(loginPage(safeNext(c.req.path + new URL(c.req.url).search)));
});

app.get('/api/session', (c) => c.json({ password: stored() !== null }));
app.post('/logout', (c) => {
  if (!sameSite(c)) return c.text('Origen no permitido.', 403);
  deleteCookie(c, COOKIE, { path: '/' });
  return c.json({ ok: true });
});

// La API gasta la cuota de Claude del usuario: solo la puede llamar la propia web de
// PERFACT. Un POST debe traer JSON (lo que obliga al navegador a pedir permiso CORS, que
// no damos) y, si trae Origin, ser del mismo sitio. Así otra página abierta en el
// navegador no puede lanzar reescrituras a escondidas contra localhost.
// La parte de investigación tiene su propio filtro de origen (y acepta subidas multipart).
app.use('/api/*', async (c, next) => {
  if (c.req.method !== 'POST' || !WRITING.has(c.req.path)) return next();
  if (!/^application\/json\b/i.test(c.req.header('content-type') ?? '')) return c.json({ error: 'Se esperaba JSON.' }, 415);
  const origin = c.req.header('origin');
  const site = c.req.header('sec-fetch-site');
  const sameHost = origin ? new URL(origin).host === c.req.header('host') : true;
  // En desarrollo la web (Vite) llama a través de su proxy: el Origin es el de Vite, pero
  // el navegador marca la petición como del mismo origen.
  if (!sameHost && site !== 'same-origin') return c.json({ error: 'Origen no permitido.' }, 403);
  return next();
});

app.get('/api/health', async (c) => c.json({ ok: true, languagetool: await ltInfo(), ai: claudeAvailable() } satisfies Health));

app.post('/api/check', async (c) => {
  const body = await c.req.json<Partial<CheckRequest>>().catch(() => null);
  if (!body || typeof body.text !== 'string') return c.json({ error: 'Falta el texto.' }, 400);
  if (body.text.length > MAX_CHARS)
    return c.json({ error: `El texto supera ${MAX_CHARS.toLocaleString('es')} caracteres. Divídelo en varios documentos.` }, 413);
  const mode = body.mode === 'en' || body.mode === 'es' ? body.mode : 'auto';
  const enVariant = body.enVariant === 'en-GB' ? 'en-GB' : 'en-US';
  try {
    return c.json(await check({ text: body.text, mode, enVariant, picky: body.picky === true }));
  } catch (err) {
    if (err instanceof LtError)
      return c.json({ error: err.message, retryAfterMs: err.retryAfterMs }, err.status as 429 | 500 | 502);
    console.error(err);
    return c.json({ error: 'Error inesperado al revisar el texto.' }, 500);
  }
});

// Sinónimos del tesauro local: instantáneo y sin gastar cuota (ni salir del equipo).
app.post('/api/synonyms', async (c) => {
  const body = await c.req.json<Partial<SynonymsRequest>>().catch(() => null);
  if (!body || typeof body.word !== 'string' || body.word.length > 60) return c.json({ error: 'Falta la palabra.' }, 400);
  return c.json(synonyms(body.word, body.lang === 'en' ? 'en' : 'es'));
});

/** Respuesta en streaming NDJSON (una línea JSON por evento) que se corta si el cliente se va. */
function ndjson<E>(c: Context, run: (send: (e: E) => Promise<unknown>, signal: AbortSignal) => Promise<void>, onError: (msg: string) => E) {
  c.header('Content-Type', 'application/x-ndjson; charset=utf-8');
  c.header('Cache-Control', 'no-cache');
  return stream(c, async (s) => {
    const ac = new AbortController();
    s.onAbort(() => ac.abort());
    const send = (e: E) => s.write(JSON.stringify(e) + '\n');
    try {
      await run(send, ac.signal);
    } catch (err) {
      if (ac.signal.aborted) return;
      console.error('[ia]', err);
      await send(onError(friendlyError(err)));
    }
  });
}

app.post('/api/rewrite', async (c) => {
  const body = await c.req.json<Partial<RewriteRequest>>().catch(() => null);
  if (!body || typeof body.text !== 'string' || !body.text.trim()) return c.json({ error: 'Falta el texto.' }, 400);
  if (body.text.length > MAX_AI_CHARS)
    return c.json({ error: `Selecciona un fragmento más corto (máx. ${MAX_AI_CHARS.toLocaleString('es')} caracteres).` }, 413);
  if (!TONES.includes(body.tone as Tone)) return c.json({ error: 'Tono desconocido.' }, 400);
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);
  const req: RewriteRequest = {
    text: body.text,
    tone: body.tone as Tone,
    instruction: str(body.instruction, 500),
    before: str(body.before, 4000),
    after: str(body.after, 4000),
    avoid: Array.isArray(body.avoid) ? body.avoid.filter((v) => typeof v === 'string').slice(-3) : undefined,
  };
  if (req.tone === 'custom' && !req.instruction?.trim()) return c.json({ error: 'Escribe qué quieres cambiar.' }, 400);

  return ndjson<RewriteEvent>(
    c,
    async (send, signal) => {
      for await (const piece of rewrite(req, signal)) await send({ t: 'delta', v: piece });
      await send({ t: 'done' });
    },
    (msg) => ({ t: 'error', msg }),
  );
});

app.post('/api/deep-check', async (c) => {
  const body = await c.req.json<Partial<DeepCheckRequest>>().catch(() => null);
  if (!body || typeof body.text !== 'string' || !body.text.trim()) return c.json({ error: 'Falta el texto.' }, 400);
  if (body.text.length > MAX_DEEP_CHARS)
    return c.json({ error: `La revisión a fondo admite hasta ${MAX_DEEP_CHARS.toLocaleString('es')} caracteres de una vez. Selecciona una parte del texto.` }, 413);
  const req: DeepCheckRequest = {
    text: body.text,
    mode: body.mode === 'en' || body.mode === 'es' ? body.mode : 'auto',
    offset: Number.isInteger(body.offset) && body.offset! >= 0 ? body.offset : 0,
  };
  return ndjson<DeepCheckEvent>(
    c,
    async (send, signal) => {
      for await (const part of deepCheck(req, signal)) await send({ t: 'issues', ...part });
      await send({ t: 'done' });
    },
    (msg) => ({ t: 'error', msg }),
  );
});

// Todo lo demás de /api: a investigación.
app.all('/api/*', (c) => toResearch(c.req.raw));

// En producción el mismo servidor sirve la web compilada (dist/).
if (process.env.NODE_ENV === 'production') {
  app.use('/*', serveStatic({ root: './dist' }));
  app.get('*', serveStatic({ path: './dist/index.html' }));
}

// API_PORT gana a PORT: en desarrollo PORT puede ser el de Vite. Solo escucha en esta
// máquina: es una herramienta personal y usa tu sesión de Claude (HOST=0.0.0.0 para abrirla).
const port = Number(process.env.API_PORT ?? process.env.PORT ?? 8787);
serve({ fetch: app.fetch, port, hostname }, async () => {
  console.log(`PERFACT en http://${hostname}:${port} · investigación: ${RESEARCH_URL} · LanguageTool: ${(await ltInfo()).url}`);
});
