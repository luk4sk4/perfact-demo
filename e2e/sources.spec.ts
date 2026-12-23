import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { fakeTexts } from './texts';

// Pestaña Fuentes con una parte de investigación de mentira: no busca papers ni gasta cuota.
const THESIS = 'La diffusion policy es hoy la mejor forma de aprender manipulación por imitación.';
const CLAIM = 'Frente a behavior cloning, sube la tasa de éxito media en manipulación.';
const NONE = 'Además, entrena en la mitad de tiempo.';
const FIGURE = 'El paro juvenil en España está en el 26,5 %.';
const TEXT = `${THESIS} ${CLAIM} ${NONE} ${FIGURE}`;
const SERIES = 'Eurostat/une_rt_a/A.Y15-24.PC_ACT.T.ES';
const DATA_BIB = '@misc{eurostat2024_abc123,\n  author = {{Eurostat}}\n}\n';
const DATA_REF = 'Eurostat. (2024). Unemployment by sex and age [Conjunto de datos]. https://db.nomics.world/' + SERIES;
const QUOTE = 'the diffusion policy improves the average success rate by 46.9% over behavior cloning baselines';
const CHI = {
  id: 7,
  title: 'Diffusion Policy for Visuomotor Robot Manipulation',
  authors: ['Cheng Chi', 'Siyuan Feng', 'Yilun Du'],
  year: 2023,
  venue: 'arXiv',
  doi: null,
  url: 'https://arxiv.org/abs/2303.04137',
  fulltext: false,
  label: 'Chi et al. 2023',
  intext: '(Chi et al., 2023)',
  reference: 'Chi, C., Feng, S., & Du, Y. (2023). Diffusion Policy for Visuomotor Robot Manipulation. arXiv. https://arxiv.org/abs/2303.04137',
};

function claim(id: string, text: string, evidence: object[], status: string, citation: object | null) {
  const start = TEXT.indexOf(text);
  return { id, kind: id === 'T' ? 'thesis' : 'claim', start, end: start + text.length, text, english: text, evidence, status, citation, reused: false };
}

const RESULT = {
  language: 'es',
  sentences: 3,
  papers: { '7': CHI },
  thesis: claim('T', THESIS, [], 'none', null),
  claims: [
    claim(
      'C1',
      CLAIM,
      [{ paper_id: 7, stance: 'supports', quote: QUOTE, source: 'abstract', page: null, section: null, note: 'Sube un 46,9 %.', checked: true }],
      'supported',
      { paper_ids: [7], text: '(Chi et al., 2023)' },
    ),
    claim('C2', NONE, [], 'none', null),
    {
      ...claim(
        'C3',
        FIGURE,
        [{ paper_id: 7, stance: 'contradicts', quote: QUOTE, source: 'abstract', page: null, section: null, note: 'Otro dato.', checked: true }],
        'contested',
        { paper_ids: [], series: SERIES, text: '(Eurostat, 2024)', reference: DATA_REF, bibtex: DATA_BIB,
          both: { text: '(Eurostat, 2024; pero véase Chi et al., 2023)', paper_ids: [7], data: [SERIES] } },
      ),
      data: [
        {
          series: SERIES, provider: 'Eurostat', dataset: 'Unemployment by sex and age', name: 'Annual – From 15 to 24 years – Total – Spain',
          period: '2024', value: 26.5, url: 'https://db.nomics.world/' + SERIES, stance: 'supports', note: 'Coincide.', checked: true,
          intext: '(Eurostat, 2024)', reference: DATA_REF,
        },
        {
          series: SERIES, provider: 'Eurostat', dataset: 'Unemployment by sex and age', name: 'Spain',
          period: '2024', value: 26.5, url: 'https://db.nomics.world/' + SERIES, stance: 'contradicts',
          note: 'España: puesto 2 de 27 en la UE en 2024.', checked: true, intext: '(Eurostat, 2024)', reference: DATA_REF,
          rank: { position: 2, of: 27, order: 'highest' },
        },
      ],
    },
  ],
};

async function open(page: Page, researchUp = true) {
  await page.route('**/api/health', (r) =>
    r.fulfill({ json: { ok: true, languagetool: { url: 'x', local: true, premium: false }, ai: { available: true } } }),
  );
  await page.route('**/api/check', (r) => {
    const { text } = r.request().postDataJSON() as { text: string };
    return r.fulfill({ json: { issues: [], segments: [{ offset: 0, length: text.length, lang: 'es' }] } });
  });
  let polls = 0;
  await page.route('**/api/writing/**', (r) => {
    if (!researchUp) return r.abort('connectionrefused');
    const url = r.request().url();
    if (url.endsWith('/status')) return r.fulfill({ json: { ok: true, max_claims: 8, papers_per_topic: 5 } });
    if (url.endsWith('/analyze')) return r.fulfill({ json: { run_id: 1, reused: false } });
    if (url.endsWith('/runs/1')) {
      const done = polls++ > 0;
      return r.fulfill({
        json: done
          ? { id: 1, status: 'done', stage: null, error: null, result: RESULT, stats: { calls_new: 7, calls_reused: 0, claims_reused: 0, claims_searched: 3, papers_read: 5, seconds: 42 } }
          : { id: 1, status: 'running', stage: { stage: 'read', done: 2, total: 5 }, error: null, result: null, stats: null },
      });
    }
    if (url.endsWith('/references'))
      return r.fulfill({ contentType: 'application/x-bibtex', body: '@misc{chi2023diffusion,\n  title = {{Diffusion Policy}}\n}\n' });
    return r.fulfill({ status: 404 });
  });
  await fakeTexts(page.context());
  await page.goto('/');
  const editor = page.getByRole('textbox', { name: 'Texto a revisar' });
  await editor.click();
  await page.keyboard.insertText(TEXT);
  if ((page.viewportSize()?.width ?? 1280) < 1024) await page.getByRole('button', { name: 'Reescribir', exact: true }).click();
  await page.getByRole('tab', { name: 'Fuentes' }).click();
  return editor;
}

test('busca fuentes, enseña a favor y sin apoyo, inserta la cita y exporta el BibTeX', async ({ page }) => {
  const editor = await open(page);
  await page.getByRole('button', { name: 'Buscar fuentes' }).click();
  await expect(page.getByText('Leyendo papers y buscando datos oficiales: 2 de 5…')).toBeVisible();

  const pane = page.locator('#pane-sources');
  await expect(pane.getByRole('textbox', { name: 'Tesis del texto' })).toHaveValue(THESIS);
  const claims = pane.locator('.claim');
  await expect(claims).toHaveCount(3);
  // Las cuatro frases quedan marcadas en el texto con su estado.
  await expect(page.locator('.cm-content .claim-mark')).toHaveCount(4);
  await expect(claims.first()).toContainText('Con apoyo');
  await expect(claims.first().locator('blockquote')).toHaveText(QUOTE);
  await expect(claims.first().getByRole('link', { name: 'Chi et al. 2023' })).toHaveAttribute('href', '/paper/7');
  await expect(claims.nth(1)).toContainText('Sin fuente encontrada');
  await expect(claims.nth(1).getByRole('button', { name: 'Insertar cita' })).toHaveCount(0);

  await claims.first().getByRole('button', { name: 'Insertar cita' }).click();
  await expect(editor).toContainText('sube la tasa de éxito media en manipulación (Chi et al., 2023). Además');
  await expect(claims.first()).toContainText('Citada');
  const refs = pane.locator('.refs');
  await expect(refs).toContainText('Chi, C., Feng, S., & Du, Y. (2023).');

  const download = page.waitForEvent('download');
  await refs.getByRole('button', { name: 'Exportar BibTeX' }).click();
  expect((await download).suggestedFilename()).toBe('referencias.bib');

  // Un dato oficial: se ve el valor, se avisa de que hay fuentes en contra y su referencia va a la lista.
  const figure = claims.nth(2);
  await expect(figure.getByRole('link', { name: 'Eurostat' }).first()).toHaveAttribute('href', 'https://db.nomics.world/' + SERIES);
  await expect(figure.locator('.ev-value').first()).toHaveText('26,5');
  await expect(figure.locator('.ev-rank')).toHaveText('puesto 2 de 27');
  await expect(figure.getByText('Comparación en la UE')).toBeVisible();
  await expect(figure.locator('.cite-warn')).toBeVisible();
  await figure.getByRole('button', { name: 'Citar las dos posturas' }).click();
  await expect(editor).toContainText('en el 26,5 % (Eurostat, 2024; pero véase Chi et al., 2023).');
  await expect(refs).toContainText('Eurostat. (2024). Unemployment by sex and age [Conjunto de datos].');
  // El BibTeX lleva el paper (del servidor) y el dato oficial (su @misc).
  const again = page.waitForEvent('download');
  await refs.getByRole('button', { name: 'Exportar BibTeX' }).click();
  const bib = readFileSync((await (await again).path())!, 'utf-8');
  expect(bib).toContain('@misc{chi2023diffusion');
  expect(bib).toContain('@misc{eurostat2024_abc123');

  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('sin la parte de investigación lo dice y cómo arrancarla', async ({ page }) => {
  await open(page, false);
  await expect(page.getByText(/La parte de investigación no responde/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Buscar fuentes' })).toBeDisabled();
});

test('el hilo une la frase con su nota y desaparece al cambiar de pestaña', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) < 1024, 'en el móvil el margen tapa el texto: no hay hilo');
  await open(page);
  await page.getByRole('button', { name: 'Buscar fuentes' }).click();
  const thread = page.locator('.thread path');
  const claims = page.locator('#pane-sources .claim');
  await claims.first().hover();
  await expect(thread).toHaveAttribute('d', /^M/);
  // Acaba a la altura de la marca de la nota señalada.
  const endsAt = async (i: number) => {
    const box = (await claims.nth(i).locator('.claim-status').boundingBox())!;
    const y = Number((await thread.getAttribute('d'))?.split(' ').at(-1));
    return Math.abs(y - (box.y + box.height / 2));
  };
  await expect.poll(() => endsAt(0)).toBeLessThan(2);
  await claims.nth(1).hover();
  await expect.poll(() => endsAt(1)).toBeLessThan(2);
  await page.getByRole('tab', { name: 'Sugerencias' }).click();
  await expect(thread).not.toHaveAttribute('d', /^M/);
});
