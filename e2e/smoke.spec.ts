import { expect, test, type Page } from '@playwright/test';
import { fakeTexts } from './texts';
import type { Issue } from '../shared/types';

/** Un LanguageTool de mentira: marca «teh» y «reunion» allí donde aparezcan. */
const TYPOS: Record<string, string> = { teh: 'the', reunion: 'reunión' };
function fakeCheck(text: string): Issue[] {
  const issues: Issue[] = [];
  for (const m of text.matchAll(/\b(teh|reunion)\b/g)) {
    issues.push({
      id: `SPELL-${m.index}-${m[0].length}`,
      offset: m.index,
      length: m[0].length,
      message: 'Posible error ortográfico.',
      title: 'Ortografía',
      replacements: [TYPOS[m[0]]!],
      category: 'correctness',
      ruleId: 'SPELL',
      issueType: 'misspelling',
      lang: m[0] === 'teh' ? 'en' : 'es',
      source: 'lt',
    });
  }
  return issues;
}

async function open(page: Page) {
  await page.route('**/api/health', (r) =>
    r.fulfill({ json: { ok: true, languagetool: { url: 'x', local: true, premium: false }, ai: { available: true } } }),
  );
  await page.route('**/api/check', (r) => {
    const { text } = r.request().postDataJSON() as { text: string };
    return r.fulfill({ json: { issues: fakeCheck(text), segments: [{ offset: 0, length: text.length, lang: 'es' }] } });
  });
  await page.route('**/api/rewrite', (r) =>
    r.fulfill({
      contentType: 'application/x-ndjson',
      body: ['{"t":"delta","v":"La reunión "}', '{"t":"delta","v":"es mañana."}', '{"t":"done"}', ''].join('\n'),
    }),
  );
  await page.route('**/api/synonyms', (r) => {
    const { word, lang } = r.request().postDataJSON() as { word: string; lang: 'es' | 'en' };
    return r.fulfill({ json: { word, lang, groups: [{ words: ['encuentro', 'junta'] }], available: true } });
  });
  await fakeTexts(page.context());
  await page.goto('/');
  return page.getByRole('textbox', { name: 'Texto a revisar' });
}

const isMobile = (page: Page) => (page.viewportSize()?.width ?? 1280) < 1024;

test('subraya, corrige con un clic y deshace', async ({ page }) => {
  const editor = await open(page);
  await editor.click();
  await page.keyboard.type('La reunion es en teh office.');
  await expect(page.locator('.mark')).toHaveCount(2);

  await page.locator('.mark', { hasText: 'reunion' }).click();
  const card = page.getByRole('dialog', { name: 'Sugerencia' });
  await expect(card).toContainText('reunión');
  await card.getByRole('button', { name: /Cambiar «reunion» por «reunión»/ }).click();
  await expect(editor).toContainText('La reunión es en teh office.');
  await expect(page.locator('.mark')).toHaveCount(1);

  await editor.click();
  await page.keyboard.press('Control+z');
  await expect(editor).toContainText('La reunion es');
});

test('los subrayados siguen a su palabra al escribir antes', async ({ page }) => {
  const editor = await open(page);
  await editor.click();
  await page.keyboard.type('Vemos teh office.');
  await expect(page.locator('.mark')).toHaveText('teh');
  await page.keyboard.press('Control+Home');
  await page.keyboard.type('Hoy, por fin, ');
  // Antes de que llegue la siguiente revisión el subrayado ya está en su sitio.
  await expect(page.locator('.mark')).toHaveText('teh');
});

test('teclado: F8 abre la siguiente y Ctrl+Intro la acepta', async ({ page }) => {
  test.skip(isMobile(page), 'atajos de teclado físico');
  const editor = await open(page);
  await editor.click();
  await page.keyboard.type('La reunion es en teh office.');
  await expect(page.locator('.mark')).toHaveCount(2);
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('F8');
  await expect(page.getByRole('dialog', { name: 'Sugerencia' })).toContainText('reunión');
  await page.keyboard.press('Control+Enter');
  await expect(editor).toContainText('La reunión es en teh');
  await expect(page.getByRole('dialog', { name: 'Sugerencia' })).toContainText('the');
  await page.keyboard.press('Control+Enter');
  await expect(editor).toContainText('La reunión es en the office.');
  await expect(page.locator('.mark')).toHaveCount(0);
});

test('ignorar y diccionario se recuerdan al recargar', async ({ page }) => {
  const editor = await open(page);
  await editor.click();
  await page.keyboard.type('La reunion es en teh office.');
  await page.locator('.mark', { hasText: 'teh' }).click();
  await page.getByRole('dialog', { name: 'Sugerencia' }).getByRole('button', { name: 'Añadir al diccionario' }).click();
  await expect(page.locator('.mark')).toHaveCount(1);
  await page.locator('.mark', { hasText: 'reunion' }).click();
  await page.getByRole('dialog', { name: 'Sugerencia' }).getByRole('button', { name: 'Ignorar' }).click();
  await expect(page.locator('.mark')).toHaveCount(0);

  await page.waitForTimeout(600); // el guardado va con un pequeño retardo
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Texto a revisar' })).toContainText('La reunion es en teh office.');
  await expect(page.getByText('Todo en orden').filter({ visible: true }).first()).toBeVisible();
  await expect(page.locator('.mark')).toHaveCount(0);
});

test('reescribe con IA, enseña los cambios y reemplaza', async ({ page }) => {
  const editor = await open(page);
  await editor.click();
  await page.keyboard.type('La reunion sera mañana.');
  if (isMobile(page)) await page.getByRole('button', { name: 'Reescribir', exact: true }).click();
  else await page.getByRole('tab', { name: 'Reescribir' }).click();
  await page.getByRole('button', { name: /^Corregir/ }).click();
  const result = page.locator('.result');
  await expect(result.locator('ins').first()).toBeVisible();
  await expect(result.locator('del').first()).toBeVisible();
  await result.getByRole('button', { name: 'Reemplazar' }).click();
  await expect(editor).toContainText('La reunión es mañana.');
  await expect(page.getByText('Texto reemplazado.')).toBeVisible();
});

test('móvil: la barra inferior abre la lista y la tarjeta sale por abajo', async ({ page }) => {
  test.skip(!isMobile(page), 'solo en pantalla estrecha');
  const editor = await open(page);
  await editor.click();
  await page.keyboard.type('La reunion es en teh office.');
  const bar = page.getByRole('navigation', { name: 'Sugerencias' });
  await expect(bar).toContainText('2 sugerencias');
  // Sin desbordes horizontales.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await bar.getByRole('button', { name: /2 sugerencias/ }).click();
  const panel = page.getByRole('complementary');
  await expect(panel).toBeInViewport();
  await panel.locator('.card', { hasText: 'reunión' }).click();
  const card = page.getByRole('dialog', { name: 'Sugerencia' });
  await expect(card).toBeInViewport();
  await card.getByRole('button', { name: /Cambiar «reunion»/ }).click();
  await expect(editor).toContainText('La reunión es en teh office.');
});

test('doble clic en una palabra: sinónimos y un clic la sustituye', async ({ page }) => {
  test.skip(isMobile(page), 'en móvil no hay tarjeta flotante sobre la selección');
  const editor = await open(page);
  await editor.click();
  await page.keyboard.type('Mañana hay reunion en el aula.');
  // Dentro de «Mañana», sea cual sea la tipografía: el centro vertical de la línea, cerca del inicio.
  const line = editor.getByText('Mañana hay');
  const box = (await line.boundingBox())!;
  await line.dblclick({ position: { x: 24, y: box.height / 2 } });
  const card = page.getByRole('dialog', { name: /Sinónimos de/ });
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'encuentro' }).click();
  await expect(editor).toContainText('encuentro');
  await expect(card).toBeHidden();
});

test('tres versiones a la vez y «Usar esta» sustituye la selección', async ({ page }) => {
  const editor = await open(page);
  await editor.click();
  await page.keyboard.type('La reunion sera mañana.');
  if (isMobile(page)) await page.getByRole('button', { name: 'Reescribir', exact: true }).click();
  else await page.getByRole('tab', { name: 'Reescribir' }).click();
  await page.getByRole('button', { name: /Ver 3 versiones/ }).click();
  const versions = page.locator('.version');
  await expect(versions).toHaveCount(3);
  await expect(versions.nth(0)).toContainText('Estándar');
  await expect(versions.nth(2)).toContainText('Formal');
  await versions.nth(1).getByRole('button', { name: 'Usar esta' }).click();
  await expect(editor).toContainText('La reunión es mañana.');
});

test('exportar a Markdown descarga el texto y el pie dice que está guardado', async ({ page }) => {
  const editor = await open(page);
  await editor.click();
  await page.keyboard.type('# Informe de prácticas');
  await expect(page.locator('.stats .saved')).toHaveText('Guardado');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Exportar' }).click();
  await page.getByRole('menuitem', { name: 'Markdown (.md)' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('informe-de-practicas.md');
});

test('varios textos: uno nuevo, cambiar, vaciar y recuperar la versión anterior', async ({ page }) => {
  const editor = await open(page);
  await editor.click();
  await page.keyboard.type('El primer texto, con unas cuantas palabras.');
  const list = page.getByRole('button', { name: /Tus textos/ });
  await list.click();
  await page.getByRole('menuitem', { name: 'Texto nuevo' }).click();
  await expect(editor).not.toContainText('primer texto');
  await editor.click();
  await page.keyboard.type('El segundo.');
  // Recargar enseguida no pierde lo último que se escribió.
  await page.reload();
  await expect(editor).toContainText('El segundo.');
  await list.click();
  await page.getByRole('menuitem', { name: /El primer texto/ }).click();
  await expect(editor).toContainText('El primer texto, con unas cuantas palabras.');

  const more = page.getByRole('button', { name: 'Más acciones del texto' });
  await more.click();
  await page.getByRole('menuitem', { name: 'Vaciar el texto' }).click();
  await expect(editor).not.toContainText('primer texto');
  await more.click();
  await page.getByRole('menuitem', { name: 'Versiones anteriores' }).click();
  await page.getByRole('dialog').getByRole('button', { name: /Recuperar/ }).first().click();
  await expect(editor).toContainText('El primer texto, con unas cuantas palabras.');
});

test('formato, título y exportar a Word', async ({ page }) => {
  const editor = await open(page);
  await editor.click();
  await page.keyboard.type('Importante');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+b');
  await expect(editor).toContainText('**Importante**');
  await page.getByRole('textbox', { name: 'Título del texto' }).fill('El salario mínimo');
  await page.getByRole('button', { name: 'Exportar' }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Word (.docx)' }).click();
  expect((await download).suggestedFilename()).toBe('el-salario-minimo.docx');
});

test('dos pestañas con el mismo texto no se pisan', async ({ page, context }) => {
  const editor = await open(page);
  const other = await context.newPage();
  const otherEditor = await open(other);
  await editor.click();
  await page.keyboard.type('Escrito en la primera.');
  await expect(otherEditor).toContainText('Escrito en la primera.');
  // Ni la lista: el texto nuevo que se crea justo después sigue ahí al recargar.
  await editor.click();
  await page.keyboard.type(' Y más.');
  await page.getByRole('button', { name: /Tus textos/ }).click();
  await page.getByRole('menuitem', { name: 'Texto nuevo' }).click();
  await page.getByRole('textbox', { name: 'Título del texto' }).fill('Nuevo de verdad');
  await expect(otherEditor).toContainText('Y más.');
  await page.waitForTimeout(1000); // lo que tardaría la otra pestaña en pisarla
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Título del texto' })).toHaveValue('Nuevo de verdad');
});

test('sin sitio en el navegador: se van versiones viejas, y cambiar de texto no pierde lo escrito', async ({ page }) => {
  const editor = await open(page);
  await editor.click();
  await page.keyboard.type('Primero.');
  await expect(page.locator('.stats .saved')).toHaveText('Guardado');
  const fill = () =>
    page.evaluate(() => {
      for (let n = 1_000_000; n >= 1; n = Math.floor(n / 2))
        for (;;) {
          try {
            localStorage.setItem('relleno', (localStorage.getItem('relleno') ?? '') + 'x'.repeat(n));
          } catch {
            break;
          }
        }
    });
  await page.evaluate(() => localStorage.setItem('perfact.doc.viejo.versions', JSON.stringify([1, 2].map((at) => ({ at, text: 'v'.repeat(50_000) })))));
  await fill();
  await page.keyboard.type(' Cabe al soltar versiones.');
  await expect(page.locator('.stats .saved')).toHaveText('Guardado');
  await page.evaluate(() => localStorage.removeItem('perfact.doc.viejo.versions'));
  await fill();
  await page.keyboard.type(' Esto ya no cabe.');
  await expect(page.locator('.stats .saved')).not.toHaveText('Guardado');
  const list = page.getByRole('button', { name: /Tus textos/ });
  await list.click();
  await page.getByRole('menuitem', { name: 'Texto nuevo' }).click();
  await expect(editor).not.toContainText('Primero');
  await list.click();
  await page.getByRole('menuitem', { name: /^Primero/ }).click();
  await expect(editor).toContainText('Esto ya no cabe.');
});

test('un guardado estropeado no deja la página en blanco', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('perfact.docs', '{"no":"es una lista"}');
    localStorage.setItem('perfact.doc.abc.text', JSON.stringify('El texto sigue aquí.'));
    localStorage.setItem('perfact.doc.abc.references', '[1, 2');
  });
  await expect(await open(page)).toContainText('El texto sigue aquí.');
});

test('concentración: solo el texto, y Escape devuelve lo demás', async ({ page }) => {
  test.skip(isMobile(page), 'en móvil el panel ya está escondido');
  await open(page);
  await page.getByRole('button', { name: 'Concentrarse en el texto' }).click();
  await expect(page.getByRole('tab', { name: 'Fuentes' })).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('tab', { name: 'Fuentes' })).toBeVisible();
});

test('móvil: desde el editor se llega al resto de PERFACT', async ({ page }) => {
  test.skip(!isMobile(page), 'solo en pantalla estrecha');
  await open(page);
  await page.getByRole('link', { name: 'Preguntar', exact: true }).click();
  await expect(page).toHaveURL(/preguntar/);
});
