import { expect, type Page, test as base } from '@playwright/test';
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
  expect(await read.json()).toEqual({
    revision: 'initial',
    words: [],
    session: null,
    nextReviewAt: null,
  });
});

test('both parents can start together and resume at Read aloud after a reveal', async ({
  page,
  browser,
  worker,
}) => {
  await page.context().setExtraHTTPHeaders(await worker.signIn('first-parent'));
  await page.goto(worker.url);
  await addWord(page, 'through', 'Walk through the gate.');

  const otherParent = await browser.newContext({
    extraHTTPHeaders: await worker.signIn('second-parent'),
  });
  try {
    const otherPage = await otherParent.newPage();
    await otherPage.goto(worker.url);

    let pendingStarts = 0;
    let releaseStarts: () => void;
    const bothStarting = new Promise<void>((resolve) => {
      releaseStarts = resolve;
    });
    for (const parent of [page, otherPage]) {
      await parent.route(
        '**/api/practice/actions',
        async (route) => {
          if (++pendingStarts === 2) releaseStarts();
          await bothStarting;
          await route.continue();
        },
        { times: 1 }
      );
    }

    await Promise.all(
      [page, otherPage].map((parent) =>
        parent.getByRole('button', { name: 'Start session' }).click()
      )
    );
    for (const parent of [page, otherPage]) {
      await expect(parent.getByRole('heading', { name: 'through' })).toBeVisible();
      await expect(parent.getByText('Read aloud')).toBeVisible();
    }

    await page.getByRole('button', { name: 'Show', exact: true }).click();
    await expect(page.getByRole('button', { name: 'through', exact: true })).toBeVisible();
    await otherPage.reload();
    await otherPage.getByRole('button', { name: 'Resume session' }).click();
    await expect(otherPage.getByRole('heading', { name: 'through' })).toBeVisible();
    await expect(otherPage.getByText('Walk through the gate.')).toBeVisible();
    await expect(otherPage.getByText('Read aloud')).toBeVisible();
  } finally {
    await otherParent.close();
  }
});

test('a mark, its next review and Undo follow the Session to another browser', async ({
  page,
  browser,
  worker,
}) => {
  const otherParent = await browser.newContext({
    extraHTTPHeaders: await worker.signIn('second-parent'),
  });
  try {
    await page.context().setExtraHTTPHeaders(await worker.signIn('first-parent'));
    await page.clock.setFixedTime(new Date('2001-01-01T00:00:00Z'));
    await page.goto(worker.url);
    await addWord(page, 'through');
    await page.getByRole('button', { name: 'Start session' }).click();
    const workerTimeBeforeMark = Date.now();
    await page.getByRole('button', { name: 'Incorrect', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();

    const otherPage = await otherParent.newPage();
    await otherPage.goto(worker.url);
    await otherPage.getByRole('button', { name: 'Resume session' }).click();
    await expect(otherPage.getByText('0 of 1 correct')).toBeVisible();
    const nextReview = otherPage.getByText(/^Next review/).locator('time');
    await expect(nextReview).toBeVisible();
    const due = Date.parse((await nextReview.getAttribute('datetime')) ?? '');
    expect(due).toBeGreaterThanOrEqual(workerTimeBeforeMark + 60_000);
    expect(due).toBeLessThanOrEqual(Date.now() + 60_000);

    await otherPage.getByRole('button', { name: 'Undo' }).click();
    await expect(otherPage.getByRole('heading', { name: 'through' })).toBeVisible();
    await expect(otherPage.getByRole('button', { name: 'Undo' })).toBeHidden();
    await page.reload();
    await page.getByRole('button', { name: 'Resume session' }).click();
    await expect(page.getByRole('heading', { name: 'through' })).toBeVisible();
    await page.getByRole('button', { name: 'Correct', exact: true }).click();
    await expect(page.getByText('1 of 1 correct')).toBeVisible();
  } finally {
    await otherParent.close();
  }
});

async function pauseNextSave(page: Page) {
  let received: () => void;
  let release: () => void;
  const requested = new Promise<void>((resolve) => {
    received = resolve;
  });
  const paused = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    '**/api/practice/actions',
    async (route) => {
      received();
      await paused;
      await route.continue();
    },
    { times: 1 }
  );
  return { requested, resume: () => release() };
}

test('a stale mark or undo keeps its original target and leaves committed Attempts unchanged', async ({
  page,
  browser,
  worker,
}) => {
  await page.context().setExtraHTTPHeaders(await worker.signIn('first-parent'));
  await page.goto(worker.url);
  await addWord(page, 'through');
  await addWord(page, 'thought');
  await page.getByRole('button', { name: 'Start session' }).click();

  const otherParent = await browser.newContext({
    extraHTTPHeaders: await worker.signIn('second-parent'),
  });
  try {
    const otherPage = await otherParent.newPage();
    await otherPage.goto(worker.url);
    await otherPage.getByRole('button', { name: 'Resume session' }).click();
    await expect(otherPage.getByRole('heading', { name: 'through' })).toBeVisible();

    const otherCorrect = otherPage.getByRole('button', { name: 'Correct', exact: true });
    const review = page.getByRole('button', { name: 'Review latest practice' });
    const mark = await pauseNextSave(page);
    await page.getByRole('button', { name: 'Incorrect', exact: true }).click();
    await mark.requested;
    try {
      await otherCorrect.click();
      await expect(otherPage.getByRole('heading', { name: 'thought' })).toBeVisible();
    } finally {
      mark.resume();
    }
    await expect(review).toBeVisible();
    await expect(page.getByRole('heading', { name: 'through' })).toBeVisible();
    await review.click();
    await expect(page.getByRole('heading', { name: 'thought' })).toBeVisible();

    const undo = await pauseNextSave(page);
    await page.getByRole('button', { name: 'Undo' }).click();
    await undo.requested;
    try {
      await otherCorrect.click();
      await expect(otherPage.getByText('2 of 2 correct')).toBeVisible();
    } finally {
      undo.resume();
    }
    await expect(review).toBeVisible();
    await expect(page.getByRole('heading', { name: 'thought' })).toBeVisible();
    await review.click();
    await expect(page.getByText('2 of 2 correct')).toBeVisible();
  } finally {
    await otherParent.close();
  }
});

test('foreground refresh keeps a revealed Word until the parent reviews current practice', async ({
  page,
  browser,
  worker,
}) => {
  await page.context().setExtraHTTPHeaders(await worker.signIn('first-parent'));
  await page.goto(worker.url);
  await addWord(page, 'through');
  await addWord(page, 'thought');
  await page.getByRole('button', { name: 'Start session' }).click();
  await page.getByRole('button', { name: 'Show', exact: true }).click();

  const otherParent = await browser.newContext({
    extraHTTPHeaders: await worker.signIn('second-parent'),
  });
  try {
    const otherPage = await otherParent.newPage();
    await otherPage.goto(worker.url);
    await otherPage.getByRole('button', { name: 'Resume session' }).click();
    await otherPage.getByRole('button', { name: 'Correct', exact: true }).click();
    await expect(otherPage.getByRole('heading', { name: 'thought' })).toBeVisible();

    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.getByText('Practice changed on another device.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'through', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Review latest practice' }).click();
    await expect(page.getByRole('heading', { name: 'thought' })).toBeVisible();
    await expect(page.getByText('Read aloud')).toBeVisible();
  } finally {
    await otherParent.close();
  }
});
