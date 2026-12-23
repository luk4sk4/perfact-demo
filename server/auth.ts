// La contraseña de PERFACT, para cuando se abre desde otros equipos (docs/otros-equipos.md).
// En `data/password.json` solo hay su resumen (scrypt) y un secreto para firmar las sesiones: cambiarla
// (`npm run password`) cambia también el secreto, y con eso se cierran todas las sesiones abiertas.
import { createHmac, randomBytes, scryptSync, scrypt, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const FILE = () => join(process.env.PERFACT_DATA || resolve(import.meta.dirname, '..', 'data'), 'password.json');
const COST = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const DAYS = 90;
export const SESSION_SECONDS = DAYS * 24 * 3600;
export const MIN_LENGTH = 10;

interface Stored {
  salt: string;
  hash: string;
  secret: string;
}

/** null si no hay contraseña puesta. Un archivo roto es un error, no una puerta abierta. */
export function stored(): Stored | null {
  let raw: string;
  try {
    raw = readFileSync(FILE(), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  const s = JSON.parse(raw) as Stored;
  if (!s.salt || !s.hash || !s.secret) throw new Error('data/password.json está incompleto: ejecuta npm run password.');
  return s;
}

export function setPassword(password: string) {
  if (password.length < MIN_LENGTH) throw new Error(`La contraseña necesita al menos ${MIN_LENGTH} caracteres.`);
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password.normalize(), salt, 32, COST).toString('hex');
  mkdirSync(resolve(FILE(), '..'), { recursive: true });
  writeFileSync(FILE(), JSON.stringify({ salt, hash, secret: randomBytes(32).toString('hex') } satisfies Stored), { mode: 0o600 });
}

export function checkPassword(password: string, s: Stored): Promise<boolean> {
  return new Promise((done, fail) =>
    scrypt(password.normalize(), s.salt, 32, COST, (err, key) => (err ? fail(err) : done(timingSafeEqual(key, Buffer.from(s.hash, 'hex'))))),
  );
}

const sign = (expires: string, s: Stored) => createHmac('sha256', s.secret).update(expires).digest('hex');

export function newSession(s: Stored, now = Date.now()): string {
  const expires = String(now + SESSION_SECONDS * 1000);
  return `${expires}.${sign(expires, s)}`;
}

export function validSession(cookie: string | undefined, s: Stored, now = Date.now()): boolean {
  const [expires = '', mac = ''] = (cookie ?? '').split('.');
  const good = Buffer.from(sign(expires, s));
  const given = Buffer.from(mac);
  return given.length === good.length && timingSafeEqual(given, good) && Number(expires) > now;
}

/** Diez fallos en un cuarto de hora y hay que esperar. Es para todos a la vez: PERFACT tiene un solo usuario. */
export class Attempts {
  private times: number[] = [];
  /** Apunta el intento (antes de comprobarlo, para que muchos a la vez no se cuelen). false si ya no quedan. */
  take(now = Date.now()): boolean {
    this.times = this.times.filter((t) => now - t < 15 * 60_000);
    if (this.times.length >= 10) return false;
    this.times.push(now);
    return true;
  }
  clear() {
    this.times = [];
  }
}

/** A dónde volver después de entrar: solo rutas de aquí. */
export const safeNext = (next: unknown) => (typeof next === 'string' && next !== '/login' && /^\/(?![/\\])[^\s\\]*$/.test(next) ? next : '/');

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** Página suelta, sin la web ni sus fuentes: hasta entrar no se sirve nada más. */
export const loginPage = (next: string, error = '') => `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Entrar en PERFACT</title><link rel="icon" href="/favicon.svg">
<style>
:root{--paper:#e6e9e8;--sheet:#fafbfa;--rule:#a9b0b1;--ink:#1a1c20;--ink-2:#454a50;--pencil:#1238d6;--on:#fafbfa;--danger:#b3261e;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--paper:#121417;--sheet:#1b1e22;--rule:#59606a;--ink:#eceeee;--ink-2:#c0c5c9;--pencil:#9db0ff;--on:#12141a;--danger:#ff9a90;color-scheme:dark}}
*{box-sizing:border-box}
body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:20px;background:var(--paper);color:var(--ink);font:16px/1.5 system-ui,sans-serif}
main{width:100%;max-width:23rem;background:var(--sheet);padding:32px 28px;border-radius:3px}
img{display:block;width:52px;height:52px;margin-bottom:18px}
h1{font:600 1.55rem/1.25 Georgia,serif;margin:0 0 22px}
label{display:block;font-weight:600;font-size:.92rem;margin-bottom:6px}
input,button{width:100%;font:inherit;border-radius:3px;min-height:46px;padding:0 12px}
input{border:1px solid var(--rule);background:transparent;color:inherit}
button{margin-top:16px;border:0;background:var(--pencil);color:var(--on);font-weight:600;cursor:pointer}
:focus-visible{outline:2px solid var(--pencil);outline-offset:2px}
[role=alert]{color:var(--danger);margin:8px 0 0;font-size:.92rem}
</style></head><body><main><img src="/favicon.svg" alt=""><h1>Entrar en PERFACT</h1>
<form method="post" action="/login"><input type="hidden" name="next" value="${escape(next)}">
<input type="text" name="username" value="perfact" autocomplete="username" hidden>
<label for="p">Contraseña</label><input id="p" name="password" type="password" autocomplete="current-password" required autofocus${error ? ' aria-invalid="true" aria-describedby="e"' : ''}>
${error ? `<p role="alert" id="e">${escape(error)}</p>` : ''}<button>Entrar</button></form></main></body></html>`;
