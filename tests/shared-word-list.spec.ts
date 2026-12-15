import { expect, test as base, type Page } from '@playwright/test';
import { startSharedWorker } from '../bin/local-shared-worker';
import { wordMastery } from '../src/practice';
import { actionsPath, wordsPath } from '../src/shared-practice-contract';
import { addWord } from './word-list-actions';

const test = base.extend<{ otherPage: Page }>({
  async otherPage({ browser, page }, use) {
    const worker = await startSharedWorker();
    const otherParent = await browser.newContext({
      extraHTTPHeaders: await worker.signIn('second-parent'),
    });
    try {
      await page.context().setExtraHTTPHeaders(await worker.signIn('first-parent'));
      const otherPage = await otherParent.newPage();
      await page.goto(worker.url);
      await otherPage.goto(worker.url);
      await use(otherPage);
    } finally {
      await otherParent.close();
      await worker.close();
    }
  },
});

test('both parents can see additions and hard deletions, and spelling matches are exact', async ({
  page,
  otherPage,
}) => {
  await expect(page.getByRole('textbox')).toHaveCount(1);
  await addWord(page, '  Café  ');
  await addWord(page, 'cafe');
  await otherPage.reload();
  await expect(otherPage.getByText('Café', { exact: true })).toBeVisible();
  await addWord(otherPage, ' Café ');
  await expect(otherPage.getByText('That spelling is already on your word list.')).toBeVisible();
  await otherPage.getByRole('button', { name: 'Delete Café', exact: true }).click();
  await expect(otherPage.getByRole('button', { name: 'Delete Café', exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('list', { name: 'Spellings' }).getByRole('strong')).toHaveText([
    'cafe',
  ]);
  await expect(page.getByRole('button', { name: 'Edit cafe' })).toHaveCount(0);
});

test('independent additions succeed from the same initial list', async ({ page, otherPage }) => {
  await addWord(page, 'through');
  await addWord(otherPage, 'thought');
  await expect(otherPage.getByRole('button', { name: 'Delete through' })).toBeVisible();
});

test('a stale mark cannot affect a deleted and re-added spelling', async ({ page, otherPage }) => {
  await addWord(page, 'through');
  await page.getByRole('button', { name: 'Practice', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'through' })).toBeVisible();
  await otherPage.reload();
  await otherPage.getByRole('button', { name: 'Delete through' }).click();
  await expect(otherPage.getByRole('button', { name: 'Delete through' })).toHaveCount(0);
  await addWord(otherPage, 'through');
  await page.getByRole('button', { name: 'Incorrect', exact: true }).click();
  await expect(
    page.getByText('Practice changed on another device.', { exact: false })
  ).toBeVisible();
  await otherPage.reload();
  await expect(otherPage.getByText('Not started')).toBeVisible();
});

test('a lost response refreshes the list after a committed add', async ({ page, otherPage }) => {
  await page.route(`**${wordsPath}`, async (route) => {
    if (route.request().method() === 'GET') return route.continue();
    expect((await route.fetch()).ok()).toBeTruthy();
    await route.abort();
  });
  await addWord(page, 'through');
  await expect(page.getByText('The save could not be confirmed.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete through' })).toHaveCount(1);
  await otherPage.reload();
  await expect(otherPage.getByRole('button', { name: 'Delete through' })).toHaveCount(1);
});

test('the word list follows practice order and re-adding clears the schedule', async ({
  page,
  otherPage,
}) => {
  await addWord(page, 'through');
  await addWord(page, 'thought');
  await page.getByRole('button', { name: 'Practice', exact: true }).click();
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'thought' })).toBeVisible();

  await otherPage.reload();
  const words = otherPage.getByRole('list', { name: 'Spellings' });
  await expect(words.getByRole('strong')).toHaveText(['thought', 'through']);
  const thought = words.getByRole('listitem').filter({ hasText: 'thought' });
  const through = words.getByRole('listitem').filter({ hasText: 'through' });
  await expect(thought.getByText('Not started', { exact: true })).toBeVisible();
  await expect(through.getByText('Developing', { exact: true })).toBeVisible();
  await through.getByRole('button', { name: 'Delete through' }).click();
  await expect(through).toHaveCount(0);
  await addWord(otherPage, 'through');
  await expect(through.getByText('Not started')).toBeVisible();
  await otherPage.getByRole('button', { name: 'Practice', exact: true }).click();
  await otherPage.getByRole('button', { name: 'Incorrect', exact: true }).click();
  await expect(otherPage.getByRole('heading', { name: 'through' })).toBeVisible();
});

async function mark(page: Page, outcome: 'Correct' | 'Incorrect') {
  const saved = page.waitForResponse(
    (response) => response.url().endsWith(actionsPath) && response.ok()
  );
  await page.getByRole('button', { name: outcome, exact: true }).click();
  await saved;
}

test('a word marked only incorrect shows Just starting', async ({ page, otherPage }) => {
  await addWord(page, 'through');
  await page.getByRole('button', { name: 'Practice', exact: true }).click();
  await mark(page, 'Incorrect');
  await mark(page, 'Incorrect');

  await otherPage.reload();
  const word = otherPage.getByRole('listitem').filter({ hasText: 'through' });
  await expect(word.getByText('Just starting', { exact: true })).toBeVisible();
  await expect(word.getByText(/Estimated recall/)).toHaveCount(0);
});

test('mastery follows stability through a missed review and an immediate success', async ({
  page,
  otherPage,
}) => {
  await addWord(page, 'through');
  await page.getByRole('button', { name: 'Practice', exact: true }).click();
  const word = otherPage.getByRole('listitem').filter({ hasText: 'through' });
  await mark(page, 'Correct');
  await mark(page, 'Correct');
  await otherPage.reload();
  await expect(word.getByText('Developing')).toBeVisible();

  await mark(page, 'Incorrect');
  await otherPage.reload();
  await expect(word.getByText('Just starting')).toBeVisible();

  await mark(page, 'Correct');
  await otherPage.reload();
  await expect(word.getByText('Just starting')).toBeVisible();
});

base('mastery uses fractional days and includes each lower boundary', () => {
  expect(wordMastery(null)).toBe('Not started');
  for (const [stability, category] of [
    [0.999, 'Just starting'],
    [1, 'Developing'],
    [6.999, 'Developing'],
    [7, 'Becoming secure'],
    [20.999, 'Becoming secure'],
    [21, 'Secure'],
    [59.999, 'Secure'],
    [60, 'Well established'],
  ] as const) {
    expect(wordMastery({ stability })).toBe(category);
  }
});
