// Claude con la suscripción del usuario (Pro/Max), no con la API de pago.
//
// Lanzamos Claude Code en modo no interactivo (`claude -p`) con la sesión de claude.ai
// que ya tiene iniciada el usuario. Para que se comporte como un simple modelo de texto:
// sin herramientas, sin MCP, sin hooks ni CLAUDE.md del usuario (solo se cargan los
// ajustes "local" de una carpeta vacía) y sin guardar la sesión en disco.

import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const CLAUDE_BIN = process.env.CLAUDE_BIN ?? 'claude';
// Sonnet por defecto: para corregir y reescribir da la misma calidad que los modelos
// grandes, responde en un par de segundos y gasta menos cuota del plan.
const MODEL = process.env.CLAUDE_MODEL || 'sonnet';
const WORKDIR = join(tmpdir(), 'perfact-claude');
mkdirSync(WORKDIR, { recursive: true });

export class ClaudeError extends Error {}

/** Entorno sin claves de API: si estuvieran, Claude Code las usaría (y facturaría por
 *  API) en vez de la suscripción. CLAUDECODE evita que se crea anidado en otra sesión. */
function cleanEnv() {
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.CLAUDECODE;
  return env;
}

/** Traduce los fallos típicos de Claude Code a un mensaje que entienda el usuario. */
function explain(raw: string): string {
  if (/not logged in|please run \/login|invalid api key|authentication|oauth/i.test(raw))
    return 'Claude Code no tiene sesión iniciada. Abre una terminal, ejecuta `claude` y entra con tu cuenta de claude.ai (/login).';
  if (/usage limit|rate limit|limit reached|resets at/i.test(raw))
    return 'Has llegado al límite de uso de tu plan de Claude. Vuelve a probar cuando se renueve.';
  return raw.trim().slice(0, 300) || 'Claude Code terminó sin respuesta.';
}

const NOT_FOUND = 'No encuentro Claude Code (`claude`). Instálalo e inicia sesión con tu cuenta, o indica su ruta en CLAUDE_BIN.';

let availability: { available: boolean; reason?: string } | null = null;
/** ¿Está instalado Claude Code? Se comprueba una vez (no gasta cuota: solo `--version`). */
export function claudeAvailable() {
  if (!availability) {
    const r = spawnSync(CLAUDE_BIN, ['--version'], { env: cleanEnv(), timeout: 15_000, windowsHide: true });
    availability = r.status === 0 ? { available: true } : { available: false, reason: NOT_FOUND };
  }
  return availability;
}

// Como mucho dos procesos de Claude a la vez: cada uno son ~300 MB y cuota del plan.
let running = 0;
const waiting: (() => void)[] = [];
async function slot(signal: AbortSignal) {
  if (running >= 2) await new Promise<void>((resolve) => waiting.push(resolve));
  if (signal.aborted) {
    waiting.shift()?.();
    throw new ClaudeError('Cancelado.');
  }
  running++;
}
function release() {
  running--;
  waiting.shift()?.();
}

/** Lanza una petición y va entregando el texto de la respuesta según llega. */
export async function* askClaude(system: string, prompt: string, signal: AbortSignal): AsyncGenerator<string> {
  await slot(signal);
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--setting-sources', 'local',
    '--tools', '',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--no-session-persistence',
    '--effort', 'low',
    '--model', MODEL,
    '--system-prompt', system,
  ];
  const child = spawn(CLAUDE_BIN, args, { cwd: WORKDIR, env: cleanEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const onAbort = () => child.kill();
  signal.addEventListener('abort', onAbort, { once: true });

  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d));
  const exited = new Promise<number | null>((resolve, reject) => {
    child.on('error', (err: NodeJS.ErrnoException) => reject(new ClaudeError(err.code === 'ENOENT' ? NOT_FOUND : err.message)));
    child.on('close', resolve);
  });
  exited.catch(() => {}); // se consulta más abajo
  child.stdin.on('error', () => {}); // si el proceso no arranca, el fallo llega por `exited`

  // El prompt va por stdin: no hay límite de longitud de la línea de comandos.
  child.stdin.end(prompt);

  let result: { is_error?: boolean; result?: string; subtype?: string } | null = null;
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      if (!line.startsWith('{')) continue;
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.type === 'stream_event') {
        const ev = msg.event;
        if (ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta') yield ev.delta.text as string;
      } else if (msg.type === 'result' || 'is_error' in msg) {
        result = msg;
      }
    }
    const code = await exited;
    if (signal.aborted) return;
    if (result?.is_error) throw new ClaudeError(explain(String(result.result ?? result.subtype ?? '')));
    if (code !== 0 && !result) throw new ClaudeError(explain(stderr || `Claude Code salió con código ${code}.`));
  } finally {
    signal.removeEventListener('abort', onAbort);
    if (child.exitCode === null) child.kill();
    release();
  }
}

/** Igual que askClaude, pero espera a la respuesta completa. */
export async function askClaudeText(system: string, prompt: string, signal: AbortSignal): Promise<string> {
  let out = '';
  for await (const piece of askClaude(system, prompt, signal)) out += piece;
  return out;
}

export function friendlyError(err: unknown): string {
  if (err instanceof ClaudeError) return err.message;
  return err instanceof Error ? explain(err.message) : String(err);
}
