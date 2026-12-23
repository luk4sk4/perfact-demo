import { expect, test, type Browser, type Page } from '@playwright/test';
import { fakeTexts, Texts } from './texts';

// Dos navegadores (dos «ordenadores») contra la misma base de mentira.
async function device(browser: Browser, store: Texts) {
  const context = await browser.newContext();
  await fakeTexts(context, store);
  await context.route('**/api/health', (r) => r.fulfill({ json: { ok: true, languagetool: { url: 'x', local: true, premium: false }, ai: { available: true } } }));
  await context.route('**/api/check', (r) => r.fulfill({ json: { issues: [], segments: [] } }));
  const page = await context.newPage();
  await page.goto('/');
  return page;
}
const editor = (page: Page) => page.getByRole('textbox', { name: 'Texto a revisar' });
const title = (page: Page) => page.getByRole('textbox', { name: 'Título del texto' });
const saved = (store: Texts, text: string) => expect.poll(() => [...store.rows.values()].some((r) => r.value?.includes(text)), { timeout: 10_000 }).toBe(true);
/** Lo mismo que volver a la pestaña: se mira enseguida si hay algo nuevo. */
const comeBack = (page: Page) => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

test('lo escrito en un ordenador aparece en otro, y al revés', async ({ browser }) => {
  const store = new Texts();
  const a = await device(browser, store);
  await title(a).fill('Mi artículo');
  await editor(a).click();
  await a.keyboard.type('Escrito en casa.');
  await saved(store, 'Escrito en casa.');
  await saved(store, 'Mi artículo');

  const b = await device(browser, store);
  await expect(editor(b)).toContainText('Escrito en casa.');
  await expect(title(b)).toHaveValue('Mi artículo');
  await editor(b).click();
  await b.keyboard.press('Control+End');
  await b.keyboard.type(' Y fuera.');
  await saved(store, 'Y fuera.');
  await comeBack(a);
  await expect(editor(a)).toContainText('Escrito en casa. Y fuera.');
});

test('si cambia en los dos a la vez, no se pierde ninguno', async ({ browser }) => {
  const store = new Texts();
  const a = await device(browser, store);
  await editor(a).click();
  await a.keyboard.type('Base.');
  await saved(store, 'Base.');
  const b = await device(browser, store);
  await expect(editor(b)).toContainText('Base.');

  store.offline.add(b.context());
  await editor(b).click();
  await b.keyboard.press('Control+End');
  await b.keyboard.type(' Desde B.');
  await expect(b.locator('.stats .saved')).toHaveText('Guardado solo en este navegador', { timeout: 10_000 });
  await editor(a).click();
  await a.keyboard.press('Control+End');
  await a.keyboard.type(' Desde A.');
  await saved(store, 'Desde A.');

  store.offline.delete(b.context());
  await comeBack(b);
  await expect(b.getByText('también cambió en otro sitio')).toBeVisible();
  await expect(editor(b)).toContainText('Base. Desde B.');
  await saved(store, 'Desde B.');
  await expect.poll(() => [...store.rows].find(([k]) => k.endsWith('.versions'))?.[1].value, { timeout: 10_000 }).toContain('Desde A.');
});

test('borrar un texto lo borra en los demás', async ({ browser }) => {
  const store = new Texts();
  const a = await device(browser, store);
  await editor(a).click();
  await a.keyboard.type('Para borrar.');
  await saved(store, 'Para borrar.');
  const b = await device(browser, store);
  await expect(editor(b)).toContainText('Para borrar.');
  await a.getByRole('button', { name: 'Más acciones del texto' }).click();
  await a.getByRole('menuitem', { name: /Eliminar/ }).click();
  await a.getByRole('dialog').getByRole('button', { name: 'Eliminar' }).click();
  // El borrado sube pieza a pieza; la ficha del texto es la última.
  await expect.poll(() => [...store.rows].find(([k]) => k.endsWith('.meta'))?.[1].value, { timeout: 10_000 }).toBeNull();
  await comeBack(b);
  await expect(editor(b)).not.toContainText('Para borrar.');
});
