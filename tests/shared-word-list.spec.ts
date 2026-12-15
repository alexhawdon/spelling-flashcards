import { expect, test as base, type Page } from '@playwright/test';
import { startSharedWorker } from '../bin/local-shared-worker';
import { wordsPath } from '../src/shared-practice-contract';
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
  await addWord(page, '  Café  ', '  Have a cup of tea in the café.  ');
  await addWord(page, 'cafe');
  await otherPage.reload();
  await expect(otherPage.getByText('Have a cup of tea in the café.')).toBeVisible();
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

test('a stale word save refreshes the list and keeps the add draft', async ({
  page,
  otherPage,
}) => {
  await addWord(page, 'through');
  await otherPage.getByRole('textbox', { name: 'Spelling' }).fill('thought');
  await otherPage
    .getByRole('textbox', { name: /Prompt sentence/ })
    .fill('I thought you were here.');
  await otherPage.getByRole('button', { name: 'Add word' }).click();
  await expect(
    otherPage.getByText('Practice changed on another device.', { exact: false })
  ).toBeVisible();
  await expect(otherPage.getByRole('button', { name: 'Delete through' })).toBeVisible();
  await expect(otherPage.getByRole('textbox', { name: 'Spelling' })).toHaveValue('thought');
  await expect(otherPage.getByRole('textbox', { name: /Prompt sentence/ })).toHaveValue(
    'I thought you were here.'
  );
  await otherPage.getByRole('button', { name: 'Add word' }).click();
  await expect(otherPage.getByRole('button', { name: 'Delete thought' })).toBeVisible();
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

test('the word list shows estimated recall in practice order and re-adding clears the schedule', async ({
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
  await expect(thought.getByText('New word')).toBeVisible();
  await expect(through.getByText(/Estimated recall \d+%/)).toBeVisible();
  await through.getByRole('button', { name: 'Delete through' }).click();
  await expect(through).toHaveCount(0);
  await addWord(otherPage, 'through');
  await expect(through.getByText('New word')).toBeVisible();
  await otherPage.getByRole('button', { name: 'Practice', exact: true }).click();
  await otherPage.getByRole('button', { name: 'Incorrect', exact: true }).click();
  await expect(otherPage.getByRole('heading', { name: 'through' })).toBeVisible();
});
