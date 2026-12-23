import { expect, test as base, type Page } from '@playwright/test';

// La demo como la abre una visita. Cualquier error de consola o conexión a otro sitio hace fallar la prueba.
const test = base.extend<{ clean: void }>({
  clean: [async ({ page, baseURL }, use) => {
    const bad: string[] = [];
    page.on('pageerror', (e) => bad.push(`error: ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && bad.push(`consola: ${m.text()}`));
    page.on('request', (r) => {
      if (/^https?:/.test(r.url()) && !r.url().startsWith(new URL(baseURL!).origin)) bad.push(`fuera: ${r.url()}`);
    });
    page.on('response', (r) => r.status() >= 400 && bad.push(`${r.status()}: ${r.url()}`));
    await use();
    expect(bad).toEqual([]);
  }, { auto: true }],
});
const mobile = (page: Page) => page.viewportSize()!.width < 1024;
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

test('todas las páginas abren en su dirección', async ({ page }) => {
  const pages: [string, string | RegExp][] = [
    ['app/preguntar/', '¿Hablar a las plantas las hace crecer más?'], ['app/pregunta/1/', 'La voz no tiene nada especial'], ['app/biblioteca/', 'Low-frequency vibration'], ['app/faltan/', 'No effect of conversation'],
    ['app/tablas/', 'Voz, ruido y plantas'], ['app/tablas/1/', '240 albahacas'], ['app/grafo/1/', 'Daily speech and basil growth'], ['app/alertas/', 'plant growth and sound'],
    ['app/ajustes/', 'Prefijo del proxy'], ['app/paper/3/', 'preregistered replication'], ['app/buscar/', 'Buscar'],
  ];
  for (const [path, text] of pages) {
    await page.goto(path);
    await expect(page.getByText(text).filter({ visible: true }).first(), path).toBeVisible();
    await expect(page.getByText('son inventados').filter({ visible: true }).first()).toBeVisible();
    await noSideScroll(page);
  }
});

test('el texto: corrige con las reglas de verdad, reescribe y revisa a fondo', async ({ page }) => {
  await page.goto('app/');
  const editor = page.getByRole('textbox', { name: 'Texto a revisar' });
  await expect(page.locator('.cm-content .mark').filter({ hasText: 'preveen' })).toBeVisible();
  await page.locator('.cm-content .mark').filter({ hasText: 'preveen' }).click();
  await page.getByRole('dialog', { name: 'Sugerencia' }).getByRole('button', { name: 'prevén' }).click();
  await expect(editor).toContainText('la mayoría prevén efectos');
  if (mobile(page)) await page.getByRole('button', { name: 'Reescribir', exact: true }).click();
  await page.getByRole('tab', { name: /Sugerencias/ }).click();
  await page.getByRole('button', { name: 'Revisar a fondo' }).click();
  await expect(page.locator('.cm-content .mark').filter({ hasText: 'por que' })).toHaveCount(1);
  await page.getByRole('tab', { name: 'Reescribir' }).click();
  await page.getByRole('button', { name: /Más corto/ }).first().click();
  await expect(page.getByText('La albahaca crece más si le lees cada mañana').first()).toBeVisible();
  if (mobile(page)) await page.reload();
  // Un texto cualquiera también se corrige.
  await editor.press('ControlOrMeta+a');
  await page.keyboard.insertText('Vamos a subir arriba.');
  await expect(page.locator('.cm-content .mark').filter({ hasText: 'subir arriba' })).toBeVisible();
  await page.reload();
  await expect(editor).toContainText('Vamos a subir arriba.');
});

test('busca las fuentes del texto e inserta las dos posturas', async ({ page }) => {
  await page.goto('app/');
  await expect(page.getByRole('textbox', { name: 'Texto a revisar' })).toContainText('Hablar a las plantas');
  if (mobile(page)) await page.getByRole('button', { name: 'Reescribir', exact: true }).click();
  await page.getByRole('tab', { name: 'Fuentes' }).click();
  await page.getByRole('button', { name: 'Buscar fuentes' }).click();
  const pane = page.locator('#pane-sources');
  await expect(pane.locator('.claim')).toHaveCount(5, { timeout: 15_000 });
  await expect(pane).toContainText('El último dato es del 38 %');
  await pane.getByRole('button', { name: 'Citar las dos posturas' }).click();
  await expect(page.getByRole('textbox', { name: 'Texto a revisar' })).toContainText('(Vega-Loren et al., 2023; pero véase Quispe et al., 2022).');
  await expect(pane.locator('.refs')).toContainText('Vega-Loren, I., Okoye, C., & Brandt, M. (2023)');
  await noSideScroll(page);
});

test('pregunta, reúne los papers, contesta y enseña la frase en el PDF', async ({ page }) => {
  await page.goto('app/preguntar/');
  await page.getByRole('textbox').first().fill('¿Sirve de algo hablarle a mis plantas?');
  await page.getByRole('button', { name: /^(Preguntar|Buscar papers|Buscar)/ }).last().click();
  await page.getByRole('button', { name: /Hecho/ }).first().click({ timeout: 10_000 });
  await expect(page.getByText('La voz no tiene nada especial')).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: /^Cita 1,/ }).click();
  const panel = page.getByRole('dialog');
  await expect(panel).toContainText('INVENTED PAPER', { timeout: 15_000 });
  await expect(panel.locator('[data-first-mark]')).toBeVisible();
});

test('lo que no sabe hacer lo dice', async ({ page }) => {
  // El navegador no apunta estas respuestas como fallos de red: las da la propia página.
  await page.goto('app/preguntar/');
  await page.getByRole('textbox').first().fill('¿Cuánto mide la Luna?');
  await page.getByRole('button', { name: /^(Preguntar|Buscar papers|Buscar)/ }).last().click();
  await expect(page.getByText('La demo no llama a Claude').first()).toBeVisible();
});

test('el paper: chat con citas y exportar referencias', async ({ page }) => {
  await page.goto('app/paper/1/');
  await expect(page.getByText('INVENTED PAPER').first()).toBeVisible({ timeout: 15_000 });
  if (mobile(page)) await page.getByRole('tab', { name: 'Preguntar al paper' }).click();
  await page.getByRole('textbox', { name: 'Tu pregunta sobre este paper' }).fill('¿Qué limitaciones reconocen?');
  await page.keyboard.press('Enter');
  await expect(page.getByText('falta un grupo con ruido')).toBeVisible();
  await page.goto('app/faltan/');
  const download = page.waitForEvent('download');
  await page.locator('a[href^="/api/export"]').first().click();
  expect((await download).suggestedFilename()).toBe('perfact.ris');
});

test('la portada y la página que falta', async ({ page }) => {
  await page.goto('./');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await noSideScroll(page);
  await page.getByRole('link', { name: 'Probar la demo' }).click();
  await expect(page.getByRole('textbox', { name: 'Texto a revisar' })).toContainText('Hablar a las plantas');
});
