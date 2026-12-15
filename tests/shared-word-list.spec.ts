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

test('deleting and re-adding a practised spelling starts a fresh card and keeps review history', async ({
  page,
  otherPage,
}) => {
  await addWord(page, 'through');
  await page.getByRole('button', { name: 'Practice', exact: true }).click();
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  const nextReview = page.locator('#next-review time');
  await expect(nextReview).toBeVisible();
  const due = await nextReview.getAttribute('datetime');
  await page.getByRole('button', { name: 'Keep practising' }).click();
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  await expect(nextReview).not.toHaveAttribute('datetime', due!);

  await otherPage.reload();
  await otherPage.getByRole('button', { name: 'Delete through' }).click();
  await expect(otherPage.getByText('Add a word to start practising.')).toBeVisible();
  await addWord(otherPage, 'through');
  await otherPage.getByRole('button', { name: 'Practice', exact: true }).click();
  await expect(otherPage.getByRole('heading', { name: 'through' })).toBeVisible();
  await expect(otherPage.getByRole('button', { name: 'Undo', exact: true })).toBeHidden();
  await otherPage.getByRole('button', { name: 'Incorrect', exact: true }).click();
  await expect(otherPage.getByRole('heading', { name: 'All caught up' })).toBeVisible();

  await otherPage.getByRole('button', { name: 'Progress', exact: true }).click();
  await expect(otherPage.getByText('1 of 1 correct')).toBeVisible();
});
