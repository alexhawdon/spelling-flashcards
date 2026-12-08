import { expect, test as base } from '@playwright/test';
import { startSharedWorker } from '../bin/local-shared-worker';
import { addWord } from './word-list-actions';

const test = base.extend<{ worker: Awaited<ReturnType<typeof startSharedWorker>> }>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture dependencies to be destructured.
  async worker({}, use) {
    const worker = await startSharedWorker();
    try {
      await use(worker);
    } finally {
      await worker.close();
    }
  },
});

test('a Word and Prompt sentence are available in both browsers after a reload', async ({
  page,
  browser,
  worker,
}) => {
  const otherParent = await browser.newContext({
    extraHTTPHeaders: await worker.signIn('second-parent'),
  });
  try {
    await page.context().setExtraHTTPHeaders(await worker.signIn('first-parent'));
    await page.goto(worker.url);
    await expect(page.getByText('Add a word to start practising.')).toBeVisible();
    await addWord(page, 'through', 'Walk through the gate.');

    const otherPage = await otherParent.newPage();
    await otherPage.goto(worker.url);
    const word = otherPage.getByRole('listitem').filter({ hasText: 'through' });
    await expect(word.getByText('through', { exact: true })).toBeVisible();
    await expect(word.getByText('Walk through the gate.')).toBeVisible();

    await page.reload();
    await expect(page.getByText('Walk through the gate.')).toBeVisible();
    await otherPage.reload();
    await expect(word.getByText('Walk through the gate.')).toBeVisible();
  } finally {
    await otherParent.close();
  }
});

test('retry confirms the original Word once and shows another parent’s later addition', async ({
  browser,
  page,
  worker,
}) => {
  await page.context().setExtraHTTPHeaders(await worker.signIn('first-parent'));
  await page.goto(worker.url);

  await page.route(
    '**/api/practice/actions',
    async (route) => {
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      await route.abort();
    },
    { times: 1 }
  );
  await page.getByRole('textbox', { name: 'Spelling', exact: true }).fill('through');
  await page.getByRole('button', { name: 'Add word' }).click();
  const retry = page.getByRole('button', { name: 'Retry' });
  await expect(retry).toBeVisible();

  const otherParent = await browser.newContext({
    extraHTTPHeaders: await worker.signIn('second-parent'),
  });
  try {
    const otherPage = await otherParent.newPage();
    await otherPage.goto(worker.url);
    await expect(otherPage.getByText('through', { exact: true })).toBeVisible();
    await addWord(otherPage, 'thought');
    await retry.click();
    await expect(page.getByRole('list', { name: 'Spellings' }).getByRole('strong')).toHaveText([
      'thought',
      'through',
    ]);
  } finally {
    await otherParent.close();
  }
});

test('the shared practice API requires a current assertion and same-origin writes', async ({
  request,
  worker,
}) => {
  const readUrl = `${worker.url}/api/practice`;
  const writeUrl = `${readUrl}/actions`;
  const signedIn = await worker.signIn('first-parent');
  const action = {
    kind: 'add word',
    id: '42e46cb1-800b-41a6-9d38-53af4837a942',
    revision: 'initial',
    spelling: 'through',
    promptSentence: '',
  };
  const missing = await request.get(readUrl);
  expect(missing.status()).toBe(401);
  const expired = await request.get(readUrl, {
    headers: await worker.signIn('first-parent', worker.audience, '0s'),
  });
  expect(expired.status()).toBe(401);
  const wrongAudience = await request.get(readUrl, {
    headers: await worker.signIn('first-parent', 'different-access-app'),
  });
  expect(wrongAudience.status()).toBe(401);
  const crossOrigin = await request.post(writeUrl, {
    headers: { ...signedIn, Origin: 'https://different.example' },
    data: action,
  });
  expect(crossOrigin.status()).toBe(403);

  const read = await request.get(readUrl, { headers: signedIn });
  expect(read.ok()).toBe(true);
  expect(read.headers()['cache-control']).toBe('private, no-store');
  expect(await read.json()).toEqual({ revision: 'initial', words: [] });
});
