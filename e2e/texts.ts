import type { BrowserContext } from '@playwright/test';

/** La base de textos de PERFACT (research/texts.py) de mentira. La misma `Texts` en dos contextos son dos ordenadores. */
export class Texts {
  rows = new Map<string, { value: string | null; rev: number }>();
  rev = 0;
  /** Navegadores que no llegan al servidor. */
  offline = new Set<BrowserContext>();
  put(key: string, value: string | null) {
    this.rows.set(key, { value, rev: ++this.rev });
    return this.rev;
  }
}
const stores = new WeakMap<BrowserContext, Texts>();

export async function fakeTexts(context: BrowserContext, store = stores.get(context) ?? new Texts()) {
  if (stores.has(context)) return;
  stores.set(context, store);
  await context.route('**/api/texts*', (r) => {
    if (store.offline.has(context)) return r.abort();
    const req = r.request();
    if (req.method() === 'PUT') {
      const { key, value, base } = req.postDataJSON() as { key: string; value: string | null; base: number };
      if ((store.rows.get(key)?.rev ?? 0) !== base) return r.fulfill({ status: 409, json: { detail: 'Choque' } });
      return r.fulfill({ json: { rev: store.put(key, value) } });
    }
    const since = Number(new URL(req.url()).searchParams.get('since'));
    const items = [...store.rows].filter(([, v]) => v.rev > since).map(([key, v]) => ({ key, ...v }));
    return r.fulfill({ json: { id: 'mentira', rev: store.rev, items } });
  });
}
