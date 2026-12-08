import { expect, test as base, type Page } from '@playwright/test';
import { startSharedWorker } from '../bin/local-shared-worker';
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

test('another parent sees an edited Prompt sentence when opening the app', async ({
  page,
  otherPage,
}) => {
  await addWord(page, 'through', 'Walk through the gate.');
  await otherPage.reload();
  await expect(otherPage.getByText('Walk through the gate.')).toBeVisible();

  await page.getByRole('button', { name: 'Edit through', exact: true }).click();
  await page.getByRole('textbox', { name: /Prompt sentence/ }).fill('  Come through the door.  ');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Come through the door.')).toBeVisible();

  await otherPage.reload();
  await expect(otherPage.getByText('Come through the door.')).toBeVisible();
  await expect(otherPage.getByText('Walk through the gate.')).toHaveCount(0);
  await otherPage.getByRole('button', { name: 'Edit through', exact: true }).click();
  await expect(otherPage.getByRole('textbox', { name: /Prompt sentence/ })).toHaveValue(
    'Come through the door.'
  );
});

test('a stale edit to a different Word is rejected and kept as a local draft', async ({
  page,
  otherPage,
}) => {
  await addWord(page, 'through', 'Walk through the gate.');
  await addWord(page, 'thought', 'I thought it was raining.');
  await otherPage.reload();

  const otherSentence = otherPage.getByRole('textbox', { name: /Prompt sentence/ });
  const otherSave = otherPage.getByRole('button', { name: 'Save changes' });
  await otherPage.getByRole('button', { name: 'Edit thought', exact: true }).click();
  await otherSentence.fill('I thought you were here.');

  await page.getByRole('button', { name: 'Edit through', exact: true }).click();
  await page.getByRole('textbox', { name: /Prompt sentence/ }).fill('Come through the door.');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Come through the door.')).toBeVisible();

  // Headless pages in independent contexts can both already be focused.
  await otherPage.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(otherPage.getByText('Come through the door.')).toBeVisible();
  await expect(otherSentence).toHaveValue('I thought you were here.');

  await otherSave.click();
  await expect(otherPage.getByRole('alert').filter({ hasText: /Practice changed/ })).toBeVisible();
  await expect(otherPage.getByText('Come through the door.')).toBeVisible();
  await expect(otherPage.getByText('I thought it was raining.')).toBeVisible();
  await expect(otherPage.getByRole('heading', { name: 'Edit thought' })).toBeVisible();
  await expect(otherSentence).toHaveValue('I thought you were here.');

  await otherSave.click();
  await expect(otherPage.getByText('I thought you were here.')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Come through the door.')).toBeVisible();
  await expect(page.getByText('I thought you were here.')).toBeVisible();
});

test('a Removed word leaves both Word lists and returns when added back', async ({
  page,
  otherPage,
}) => {
  await addWord(page, 'café');
  await addWord(page, 'cafe');

  await page.getByRole('button', { name: 'Edit café', exact: true }).click();
  await page.getByRole('button', { name: 'Remove word' }).click();
  await expect(page.getByRole('list', { name: 'Spellings' }).getByRole('strong')).toHaveText([
    'cafe',
  ]);

  await otherPage.reload();
  const otherWords = otherPage.getByRole('list', { name: 'Spellings' }).getByRole('strong');
  await expect(otherWords).toHaveText(['cafe']);
  await addWord(otherPage, '  café  ');
  await expect(otherWords).toHaveText(['café', 'cafe']);
});

test('editing trims the spelling and treats only an exact match as a duplicate', async ({
  page,
  otherPage,
}) => {
  await addWord(page, 'Café');
  await addWord(page, 'cafe');

  await page.getByRole('button', { name: 'Edit cafe', exact: true }).click();
  const spelling = page.getByRole('textbox', { name: 'Spelling', exact: true });
  const saveChanges = page.getByRole('button', { name: 'Save changes' });
  await spelling.fill('  Café  ');
  await saveChanges.click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'That spelling is already on your word list.' })
  ).toBeVisible();

  await spelling.fill('  café  ');
  await saveChanges.click();
  await expect(page.getByRole('button', { name: 'Edit café', exact: true })).toBeVisible();

  await otherPage.reload();
  await expect(otherPage.getByRole('list', { name: 'Spellings' }).getByRole('strong')).toHaveText([
    'café',
    'Café',
  ]);
});

test('restoring a practised Word keeps its Attempt and next review under the original spelling', async ({
  page,
  otherPage,
}) => {
  await addWord(page, 'loose');
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'loose', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  const nextReview = page.getByText(/^Next review/).locator('time');
  await expect(nextReview).toBeVisible();
  const originalReview = await nextReview.evaluate((time: HTMLTimeElement) => time.dateTime);

  await otherPage.reload();
  await otherPage.getByRole('button', { name: 'Edit loose', exact: true }).click();
  await otherPage.getByRole('button', { name: 'Remove word' }).click();
  await expect(otherPage.getByText('Add a word to start practising.')).toBeVisible();
  await addWord(otherPage, '  loose  ');

  const resume = otherPage.getByRole('button', { name: 'Resume session' });
  await resume.click();
  await expect(otherPage.getByRole('heading', { name: 'All caught up' })).toBeVisible();
  await expect(otherPage.getByText('1 of 1 correct')).toBeVisible();
  await expect(otherPage.getByText(/^Next review/).locator('time')).toHaveAttribute(
    'datetime',
    originalReview
  );

  await otherPage.getByRole('button', { name: 'Word list' }).click();
  await otherPage.getByRole('button', { name: 'Edit loose', exact: true }).click();
  await otherPage.getByRole('textbox', { name: 'Spelling', exact: true }).fill('lose');
  await otherPage.getByRole('button', { name: 'Save changes' }).click();
  await expect(otherPage.getByRole('button', { name: 'Edit lose', exact: true })).toBeVisible();
  await resume.click();
  await expect(otherPage.getByRole('heading', { name: 'lose', exact: true })).toBeVisible();
  await otherPage.getByRole('button', { name: 'Incorrect', exact: true }).click();
  await expect(otherPage.getByText('1 of 2 correct')).toBeVisible();
});
