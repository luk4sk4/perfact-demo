// Pasarela a la parte de investigación (Python, research/): todo /api que no atiende este
// servidor va tal cual a FastAPI. Así la web tiene un solo origen (sin CORS) y una sola URL.

export const RESEARCH_URL = (process.env.RESEARCH_URL ?? `http://127.0.0.1:${process.env.PERFACT_PORT ?? 8471}`).replace(/\/$/, '');

/** Nombres con los que este ordenador se llama a sí mismo, con o sin puerto. */
export const LOOPBACK = /^(127\.0\.0\.1|localhost|\[::1\]|::1)(:\d+)?$/i;

/** El nombre con el que se abre desde fuera, por ejemplo `mi-equipo.mi-red.ts.net:8443` (docs/otros-equipos.md). */
export const PUBLIC_HOST = (process.env.PERFACT_PUBLIC_HOST ?? '').toLowerCase();

/** ¿Es uno de los nombres de esta PERFACT? */
export const knownHost = (host: string, publicHost = PUBLIC_HOST) => LOOPBACK.test(host) || (publicHost !== '' && host.toLowerCase() === publicHost);

const HOP = ['host', 'cookie', 'connection', 'content-length', 'transfer-encoding', 'keep-alive', 'upgrade'];

export async function toResearch(req: Request, base = RESEARCH_URL): Promise<Response> {
  const url = new URL(req.url);
  const headers = new Headers(req.headers);
  for (const h of HOP) headers.delete(h);
  // Python solo se fía de este ordenador: la web abierta por el nombre de fuera es la misma, y ya ha pasado la contraseña.
  if (PUBLIC_HOST && headers.get('origin')?.toLowerCase() === `https://${PUBLIC_HOST}`) headers.delete('origin');
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  let res: Response;
  try {
    res = await fetch(base + url.pathname + url.search, {
      method: req.method,
      headers,
      body: hasBody ? req.body : undefined,
      // @ts-expect-error: Node necesita `duplex` para mandar un cuerpo en streaming (subidas de PDF).
      duplex: hasBody ? 'half' : undefined,
      redirect: 'manual',
      signal: req.signal,
    });
  } catch {
    return Response.json(
      { detail: 'La parte de investigación no responde. Cierra PERFACT y vuelve a abrirlo con `.\\start.ps1`.' },
      { status: 503 },
    );
  }
  // fetch ya ha descomprimido el cuerpo: esas cabeceras ya no valen.
  const out = new Headers(res.headers);
  for (const h of ['content-encoding', 'content-length', 'transfer-encoding', 'connection']) out.delete(h);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: out });
}
