import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  type BrowserContext,
  expect,
  type Page,
  type Request,
  test as base,
} from '@playwright/test';
import { createEmptyCard, fsrs, Rating } from 'ts-fsrs';
import { startSharedWorker } from '../bin/local-shared-worker';
import type { SharedAction, SharedPracticeView } from '../src/shared-practice-contract';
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
    latestSession: null,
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

async function pauseNextRequest(target: Page | BrowserContext, url: string) {
  let received: () => void;
  let release: () => void;
  const requested = new Promise<void>((resolve) => {
    received = resolve;
  });
  const paused = new Promise<void>((resolve) => {
    release = resolve;
  });
  await target.route(
    url,
    async (route) => {
      received();
      await paused;
      await route.continue();
    },
    { times: 1 }
  );
  return { requested, resume: () => release() };
}

function pauseNextSave(page: Page) {
  return pauseNextRequest(page, '**/api/practice/actions');
}

test('either parent can finish the original Session once and see its result', async ({
  page,
  browser,
  worker,
}) => {
  await page.context().setExtraHTTPHeaders(await worker.signIn('first-parent'));
  await page.goto(worker.url);
  await addWord(page, 'through');
  await addWord(page, 'thought');
  await page.getByRole('button', { name: 'Start session' }).click();
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'thought' })).toBeVisible();

  const otherParent = await browser.newContext({
    extraHTTPHeaders: await worker.signIn('second-parent'),
  });
  try {
    const otherPage = await otherParent.newPage();
    await otherPage.goto(worker.url);
    await otherPage.getByRole('button', { name: 'Resume session' }).click();
    const finish = await pauseNextSave(page);
    await page.getByRole('button', { name: 'Finish session' }).click();
    await finish.requested;
    try {
      await otherPage.getByRole('button', { name: 'Finish session' }).click();
      await expect(otherPage.getByRole('region', { name: 'Last session' })).toHaveText(
        /1 of 1 correct/
      );
      await otherPage.getByRole('button', { name: 'Start session' }).click();
      await expect(otherPage.getByRole('heading', { name: 'thought' })).toBeVisible();
    } finally {
      finish.resume();
    }

    await page.getByRole('button', { name: 'Review latest practice' }).click();
    await expect(page.getByRole('heading', { name: 'thought' })).toBeVisible();
    await page.getByRole('button', { name: 'Finish session' }).click();
    await expect(page.getByRole('region', { name: 'Last session' })).toHaveText(/1 of 1 correct/);
    await otherPage.reload();
    await expect(otherPage.getByRole('button', { name: 'Start session' })).toBeVisible();
    await expect(otherPage.getByRole('region', { name: 'Last session' })).toHaveText(
      /1 of 1 correct/
    );
    for (const parent of [page, otherPage]) {
      const progress = parent.getByRole('button', { name: 'Progress' });
      await expect(progress).toBeVisible();
      await progress.click();
      const sessions = parent
        .getByRole('region', { name: 'Session history' })
        .getByRole('listitem');
      await expect(sessions).toHaveCount(1);
      await expect(sessions).toHaveText(/1 of 1 correct/);
    }
  } finally {
    await otherParent.close();
  }
});

async function seedProgress(storagePath: string) {
  const seedWorker = await startSharedWorker({ storagePath });
  try {
    const response = await fetch(`${seedWorker.url}/api/practice`, {
      headers: await seedWorker.signIn('fixture'),
    });
    if (!response.ok) throw new Error('Could not initialise local practice for the fixture.');
  } finally {
    await seedWorker.close();
  }

  const objectPath = join(storagePath, 'do');
  const databases = (await readdir(objectPath, { recursive: true })).filter((path) =>
    /[a-f0-9]{64}\.sqlite$/.test(path)
  );
  if (databases.length !== 1) throw new Error('Expected one disposable practice database.');
  const database = new DatabaseSync(join(objectPath, databases[0]));
  try {
    database.exec('BEGIN');
    const session = database.prepare(
      'INSERT INTO completed_sessions (id, startedAt, correct, total) VALUES (?, ?, ?, 1)'
    );
    const attempt = database.prepare(
      `INSERT INTO attempts (id, sessionId, spelling, correct, markedAt, review)
       VALUES (?, ?, 'café', ?, ?, ?)`
    );
    const start = new Date('2025-01-06T12:00:00Z');
    const card = fsrs().next(createEmptyCard(start), start, Rating.Good).card;
    database
      .prepare(
        "INSERT INTO words (spelling, promptSentence, addedAt, card) VALUES ('café', '', ?, ?)"
      )
      .run(start.toISOString(), JSON.stringify(card));
    let sessionSequence = 0;
    const addSession = (markedAt: string, correct: number, review: number) => {
      const sessionId = `00000000-0000-4000-8000-${String(++sessionSequence).padStart(12, '0')}`;
      session.run(sessionId, markedAt, correct);
      attempt.run(crypto.randomUUID(), sessionId, correct, markedAt, review);
    };

    for (let week = 0; week < 52; week++) {
      const markedAt = new Date(start);
      markedAt.setUTCDate(start.getUTCDate() + week * 7);
      for (let sessionIndex = 0; sessionIndex < 20; sessionIndex++) {
        addSession(markedAt.toISOString(), sessionIndex % 2, Number(week + sessionIndex > 0));
      }
    }
    addSession('2026-06-28T22:55:00.000Z', 0, 1);
    addSession('2026-06-28T23:05:00.000Z', 1, 1);
    addSession('2026-06-29T00:05:00.000Z', 0, 1);
    database.exec('COMMIT');
  } finally {
    database.close();
  }
}

test('Progress pages older history and groups marked Reviews in the reader’s local weeks', async ({
  browser,
}) => {
  const storagePath = await mkdtemp(join(tmpdir(), 'spelling-progress-'));
  try {
    await seedProgress(storagePath);
    const worker = await startSharedWorker({ storagePath });
    try {
      const london = await browser.newContext({
        timezoneId: 'Europe/London',
        extraHTTPHeaders: await worker.signIn('first-parent'),
      });
      const utc = await browser.newContext({
        timezoneId: 'UTC',
        extraHTTPHeaders: await worker.signIn('second-parent'),
      });
      try {
        const page = await london.newPage();
        const progressRequests: URL[] = [];
        page.on('request', (request) => {
          const url = new URL(request.url());
          if (url.pathname.startsWith('/api/practice/progress/')) progressRequests.push(url);
        });
        await page.goto(worker.url);
        await expect(page.getByRole('region', { name: 'Last session' })).toHaveText(
          /0 of 1 correct/
        );
        await addWord(page, 'cafe');
        await page.getByRole('button', { name: 'Start session' }).click();
        await expect(page.getByRole('heading', { name: 'cafe', exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'Incorrect', exact: true }).click();
        await expect(page.getByRole('heading', { name: 'café', exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'Correct', exact: true }).click();
        await expect(page.getByText('1 of 2 correct')).toBeVisible();
        expect(progressRequests).toHaveLength(0);

        await page.getByRole('button', { name: 'Progress' }).click();
        const weekly = page.getByRole('region', { name: 'Weekly review accuracy' });
        const weeks = weekly.getByRole('listitem');
        await expect(weeks).toHaveCount(8);
        await expect(weeks.nth(0)).toHaveText(/so far.*1 of 1 correct/);
        await expect(weeks.nth(1)).toHaveText(/Week of 29 Jun 2026.*1 of 2 correct/);
        await expect(weeks.nth(2)).toHaveText(/Week of 22 Jun 2026.*0 of 1 correct/);

        const history = page.getByRole('region', { name: 'Session history' });
        const sessions = history.getByRole('listitem');
        await expect(sessions).toHaveCount(12);
        await expect(sessions.nth(0)).toHaveText(/29 Jun 2026.*0 of 1 correct/);
        await expect(sessions.nth(1)).toHaveText(/29 Jun 2026.*1 of 1 correct/);
        await expect(sessions.nth(2)).toHaveText(/28 Jun 2026.*0 of 1 correct/);
        await history.getByRole('button', { name: 'Show older sessions' }).click();
        await expect(sessions).toHaveCount(24);
        await expect(sessions.locator('time', { hasText: '29 Dec 2025' })).toHaveCount(20);
        await expect(sessions.nth(23)).toHaveText(/22 Dec 2025.*1 of 1 correct/);

        await weekly.getByRole('button', { name: 'Show older weeks' }).click();
        await expect(weeks).toHaveCount(16);
        await expect(weeks.nth(8)).toHaveText(/Week of 24 Nov 2025.*10 of 20 correct/);
        expect(progressRequests).toHaveLength(4);
        expect(progressRequests.slice(2).every((url) => url.searchParams.has('before'))).toBe(true);

        const otherPage = await utc.newPage();
        await otherPage.goto(worker.url);
        await expect(otherPage.getByRole('button', { name: 'Resume session' })).toBeVisible();
        await otherPage.getByRole('button', { name: 'Progress' }).click();
        const otherWeeks = otherPage.getByRole('region', { name: 'Weekly review accuracy' });
        const otherResults = otherWeeks.getByRole('listitem');
        await expect(otherResults.nth(0)).toHaveText(/so far.*1 of 1 correct/);
        await expect(otherResults.nth(1)).toHaveText(/Week of 29 Jun 2026.*0 of 1 correct/);
        await expect(otherResults.nth(2)).toHaveText(/Week of 22 Jun 2026.*1 of 2 correct/);
      } finally {
        await Promise.all([london.close(), utc.close()]);
      }
    } finally {
      await worker.close();
    }
  } finally {
    await rm(storagePath, { recursive: true, force: true });
  }
});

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

type ResponseLoss = 'before commit' | 'after commit';
const actionRoute = '**/api/practice/actions';

function sessionButton(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true });
}

async function interruptSessionSave(page: Page, button: string, loss: ResponseLoss) {
  await expect(sessionButton(page, button)).toBeVisible();
  const request = page.waitForRequest(actionRoute);
  await page.route(
    actionRoute,
    async (route) => {
      if (loss === 'after commit') expect((await route.fetch()).ok()).toBe(true);
      await route.abort();
    },
    { times: 1 }
  );
  await sessionButton(page, button).click();
  await expect(page.getByText(/The practice save could not be confirmed/)).toBeVisible();
  await expect(sessionButton(page, 'Retry')).toBeEnabled();
  await expect(sessionButton(page, button)).toBeDisabled();
  const original = (await request).postData();
  expect(original).not.toBeNull();
  return original;
}

async function retryInterruptedSave(page: Page, original: string | null) {
  const retry = sessionButton(page, 'Retry');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(retry).toBeVisible();

  const requests: (string | null)[] = [];
  const recordRequest = (request: Request) => {
    if (new URL(request.url()).pathname === '/api/practice/actions') {
      requests.push(request.postData());
    }
  };
  page.on('request', recordRequest);
  const paused = await pauseNextSave(page);
  await retry.evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  try {
    await paused.requested;
    await expect(retry).toBeDisabled();
  } finally {
    paused.resume();
  }
  await expect(retry).toBeHidden();
  page.off('request', recordRequest);
  expect(requests).toEqual([original]);
}

function sessionHistory(page: Page) {
  return page.getByRole('region', { name: 'Session history' }).getByRole('listitem');
}

const saveConfirmed = 'The original save was confirmed.';

for (const loss of ['before commit', 'after commit'] as const) {
  const committed = loss === 'after commit';

  test(`Retry resolves a mark lost ${loss} after the other parent marks`, async ({
    page,
    browser,
    worker,
  }) => {
    await page.context().setExtraHTTPHeaders(await worker.signIn('first-parent'));
    await page.goto(worker.url);
    await addWord(page, 'through');
    await addWord(page, 'thought');
    await sessionButton(page, 'Start session').click();
    await expect(page.getByRole('heading', { name: 'through' })).toBeVisible();

    const other = await browser.newContext({
      extraHTTPHeaders: await worker.signIn('second-parent'),
    });
    const refresh = await pauseNextRequest(page.context(), '**/api/practice');
    try {
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await refresh.requested;
      const original = await interruptSessionSave(page, 'Incorrect', loss);

      const otherPage = await other.newPage();
      await otherPage.goto(worker.url);
      await sessionButton(otherPage, 'Resume session').click();
      await expect(
        otherPage.getByRole('heading', { name: committed ? 'thought' : 'through' })
      ).toBeVisible();
      await sessionButton(otherPage, 'Correct').click();
      await expect(
        otherPage.getByRole('heading', { name: committed ? 'All caught up' : 'thought' })
      ).toBeVisible();

      const refreshed = page.waitForResponse('**/api/practice');
      refresh.resume();
      await refreshed;
      await retryInterruptedSave(page, original);
      if (committed) {
        await expect(page.getByText(saveConfirmed)).toBeVisible();
        await expect(page.getByText('1 of 2 correct')).toBeVisible();
      } else {
        await expect(page.getByText('Practice changed on another device.')).toBeVisible();
        await expect(page.getByRole('heading', { name: 'through' })).toBeVisible();
        await sessionButton(page, 'Review latest practice').click();
        await expect(page.getByRole('heading', { name: 'thought' })).toBeVisible();
      }

      await sessionButton(page, 'Finish session').click();
      await expect(sessionButton(page, 'Finish session')).toBeHidden();
      await sessionButton(page, 'Progress').click();
      await expect(sessionHistory(page)).toHaveText([
        committed ? /1 of 2 correct/ : /1 of 1 correct/,
      ]);
    } finally {
      refresh.resume();
      await other.close();
    }
  });

  test(`Retry resolves Undo lost ${loss} after the other parent marks`, async ({
    page,
    browser,
    worker,
  }) => {
    await page.context().setExtraHTTPHeaders(await worker.signIn('first-parent'));
    await page.goto(worker.url);
    await addWord(page, 'through');
    await addWord(page, 'thought');
    await sessionButton(page, 'Start session').click();
    await sessionButton(page, 'Correct').click();
    await expect(page.getByRole('heading', { name: 'thought' })).toBeVisible();
    const original = await interruptSessionSave(page, 'Undo', loss);

    const other = await browser.newContext({
      extraHTTPHeaders: await worker.signIn('second-parent'),
    });
    try {
      const otherPage = await other.newPage();
      await otherPage.goto(worker.url);
      await sessionButton(otherPage, 'Resume session').click();
      await expect(
        otherPage.getByRole('heading', { name: committed ? 'through' : 'thought' })
      ).toBeVisible();
      await sessionButton(otherPage, 'Incorrect').click();
      await expect(
        otherPage.getByRole('heading', { name: committed ? 'thought' : 'All caught up' })
      ).toBeVisible();
      if (committed) {
        await sessionButton(otherPage, 'Finish session').click();
        await expect(otherPage.getByRole('region', { name: 'Last session' })).toHaveText(
          /0 of 1 correct/
        );
      }

      await retryInterruptedSave(page, original);
      if (committed) {
        await expect(page.getByText(saveConfirmed)).toBeVisible();
        await expect(page.getByRole('heading', { name: 'Word list' })).toBeVisible();
        await expect(sessionButton(page, 'Word list')).toHaveAttribute('aria-current', 'page');
      } else {
        await expect(page.getByText('Practice changed on another device.')).toBeVisible();
        await expect(page.getByRole('heading', { name: 'thought' })).toBeVisible();
        await sessionButton(page, 'Review latest practice').click();
        await expect(page.getByText('1 of 2 correct')).toBeVisible();
        await sessionButton(page, 'Finish session').click();
      }

      await sessionButton(page, 'Progress').click();
      await expect(sessionHistory(page)).toHaveText([
        committed ? /0 of 1 correct/ : /1 of 2 correct/,
      ]);
    } finally {
      await other.close();
    }
  });

  test(`Retry resolves Finish lost ${loss} after the other parent saves`, async ({
    page,
    browser,
    worker,
  }) => {
    await page.context().setExtraHTTPHeaders(await worker.signIn('first-parent'));
    await page.goto(worker.url);
    await addWord(page, 'through');
    await addWord(page, 'thought');
    await addWord(page, 'though');
    await sessionButton(page, 'Progress').click();
    await sessionButton(page, 'Practice').click();
    await sessionButton(page, 'Correct').click();
    await expect(page.getByRole('heading', { name: 'thought' })).toBeVisible();
    const original = await interruptSessionSave(page, 'Finish session', loss);

    const other = await browser.newContext({
      extraHTTPHeaders: await worker.signIn('second-parent'),
    });
    try {
      const otherPage = await other.newPage();
      await otherPage.goto(worker.url);
      await sessionButton(otherPage, committed ? 'Start session' : 'Resume session').click();
      await expect(otherPage.getByRole('heading', { name: 'thought' })).toBeVisible();
      await sessionButton(otherPage, 'Incorrect').click();
      await expect(otherPage.getByRole('heading', { name: 'though' })).toBeVisible();

      await retryInterruptedSave(page, original);
      if (committed) {
        await expect(page.getByText(saveConfirmed)).toBeVisible();
        await expect(sessionHistory(page)).toHaveText([/1 of 1 correct/]);
        await sessionButton(page, 'Practice').click();
      } else {
        await expect(page.getByText('Practice changed on another device.')).toBeVisible();
        await expect(page.getByRole('heading', { name: 'thought' })).toBeVisible();
        await sessionButton(page, 'Review latest practice').click();
      }
      await expect(page.getByRole('heading', { name: 'though' })).toBeVisible();
      await sessionButton(page, 'Finish session').click();
      await expect(sessionHistory(page)).toHaveText(
        committed ? [/0 of 1 correct/, /1 of 1 correct/] : [/1 of 2 correct/]
      );
    } finally {
      await other.close();
    }
  });
}

test('Retry applies an interrupted mark once while its original prompt is current', async ({
  page,
  worker,
}) => {
  await page.context().setExtraHTTPHeaders(await worker.signIn('first-parent'));
  await page.goto(worker.url);
  await addWord(page, 'through');
  await sessionButton(page, 'Start session').click();
  await expect(page.getByRole('heading', { name: 'through' })).toBeVisible();

  const original = await interruptSessionSave(page, 'Correct', 'before commit');
  await retryInterruptedSave(page, original);
  await expect(page.getByText(saveConfirmed)).toBeVisible();
  await expect(page.getByText('1 of 1 correct')).toBeVisible();
});

test('leaving or reloading an interrupted Session discards Retry and reads committed practice', async ({
  page,
  worker,
}) => {
  await page.context().setExtraHTTPHeaders(await worker.signIn('first-parent'));
  await page.goto(worker.url);
  await addWord(page, 'through');
  await addWord(page, 'thought');
  await sessionButton(page, 'Start session').click();
  await interruptSessionSave(page, 'Correct', 'before commit');
  await sessionButton(page, 'Progress').click();
  await expect(sessionButton(page, 'Retry')).toBeHidden();
  await sessionButton(page, 'Practice').click();
  await expect(page.getByRole('heading', { name: 'through' })).toBeVisible();
  await expect(sessionButton(page, 'Retry')).toBeHidden();

  await interruptSessionSave(page, 'Correct', 'after commit');
  const saves: unknown[] = [];
  const recordSave = (request: Request) => {
    if (new URL(request.url()).pathname === '/api/practice/actions') {
      saves.push(request.postDataJSON());
    }
  };
  page.on('request', recordSave);
  await page.reload();
  await expect(sessionButton(page, 'Resume session')).toBeVisible();
  await expect(sessionButton(page, 'Retry')).toBeHidden();
  expect(saves).toHaveLength(0);
  page.off('request', recordSave);
  await sessionButton(page, 'Resume session').click();
  await expect(page.getByRole('heading', { name: 'thought' })).toBeVisible();
  await sessionButton(page, 'Finish session').click();
  await expect(page.getByRole('region', { name: 'Last session' })).toHaveText(/1 of 1 correct/);
});

test('an expired sign-in on Retry requests sign-in again', async ({ page, worker }) => {
  await page.context().setExtraHTTPHeaders(await worker.signIn('first-parent'));
  await page.goto(worker.url);
  await addWord(page, 'through');
  await sessionButton(page, 'Start session').click();
  await interruptSessionSave(page, 'Correct', 'before commit');

  await page
    .context()
    .setExtraHTTPHeaders(await worker.signIn('first-parent', worker.audience, '0s'));
  await sessionButton(page, 'Retry').click();
  await expect(page.getByText('Sign in again to use shared practice.')).toBeVisible();
  await expect(sessionButton(page, 'Retry')).toBeHidden();
  await expect(page.getByRole('heading', { name: 'through' })).toBeVisible();
});

test('the Worker rejects a Session save ID already used for a different action', async ({
  page,
  worker,
}) => {
  await page.context().setExtraHTTPHeaders(await worker.signIn('first-parent'));
  await page.goto(worker.url);
  await addWord(page, 'through');
  const opening = page.waitForRequest(actionRoute);
  await sessionButton(page, 'Start session').click();
  const { id } = (await opening).postDataJSON();
  await interruptSessionSave(page, 'Correct', 'before commit');

  await page.route(
    actionRoute,
    (route) => route.continue({ postData: { ...route.request().postDataJSON(), id } }),
    { times: 1 }
  );
  await sessionButton(page, 'Retry').click();
  await expect(page.getByText('That save ID already belongs to another action.')).toBeVisible();
  await expect(sessionButton(page, 'Retry')).toBeHidden();
  await expect(page.getByRole('heading', { name: 'through' })).toBeVisible();
});

test('paused saves receive their own message on the Session screen', async ({ page, worker }) => {
  await page.context().setExtraHTTPHeaders(await worker.signIn('first-parent'));
  await page.goto(worker.url);
  await addWord(page, 'through');
  await sessionButton(page, 'Start session').click();
  await expect(page.getByRole('heading', { name: 'through' })).toBeVisible();
  const message = 'Shared practice saves are paused.';
  await page.route(
    actionRoute,
    (route) => route.fulfill({ status: 503, json: { status: 'paused', message } }),
    { times: 1 }
  );

  await sessionButton(page, 'Correct').click();
  await expect(page.getByText(message)).toBeVisible();
  await expect(sessionButton(page, 'Retry')).toBeHidden();
  await expect(page.getByRole('heading', { name: 'through' })).toBeVisible();
});

test('restore invalidates a pending retry even if the accepted action is present in the snapshot', async ({
  request,
}) => {
  const storagePath = await mkdtemp(join(tmpdir(), 'spelling-recovery-'));
  const practicePath = '/api/practice';
  const recoveryPath = '/api/maintenance/recovery';
  const activeVersion = crypto.randomUUID();
  const activeSha = 'a'.repeat(40);
  const runId = crypto.randomUUID();
  const accepted = {
    kind: 'add word',
    spelling: 'because',
    promptSentence: '',
    revision: 'initial',
    id: crypto.randomUUID(),
  } as const;
  const recoveryOptions = { id: activeVersion, tag: activeSha };
  let worker = await startSharedWorker({ storagePath });
  const parents = async () => ({ ...(await worker.signIn('parent')), Origin: worker.url });
  const save = async (action: SharedAction) =>
    request.post(worker.url + practicePath + '/actions', {
      headers: await parents(),
      data: action,
    });
  const read = async () => request.get(worker.url + practicePath, { headers: await parents() });

  try {
    expect((await save(accepted)).status()).toBe(200);
    expect((await save(accepted)).status()).toBe(200);
    const opened = (
      await (
        await save({
          kind: 'open session',
          id: crypto.randomUUID(),
          revision: (await (await read()).json()).revision,
          sessionId: null,
        })
      ).json()
    ).view as SharedPracticeView;
    const sessionId = opened.session!.id;
    const attemptId = crypto.randomUUID();
    const marked = (
      await (
        await save({
          kind: 'mark',
          id: attemptId,
          revision: opened.revision,
          sessionId,
          spelling: 'because',
          outcome: 'correct',
        })
      ).json()
    ).view as SharedPracticeView;
    expect(
      (
        await save({
          kind: 'finish',
          id: crypto.randomUUID(),
          revision: marked.revision,
          sessionId,
        })
      ).status()
    ).toBe(200);
    const original = (await (await read()).json()) as SharedPracticeView;
    const unsaved = {
      ...accepted,
      spelling: 'between',
      revision: original.revision,
      id: crypto.randomUUID(),
    };
    await worker.close();

    // The stored practice represents the reopened snapshot. Use a return bookmark
    // before the local bookmark because workerd does not implement hosted PITR.
    const databases = await readdir(join(storagePath, 'do'), { recursive: true });
    const objectId = databases.join('\n').match(/([a-f0-9]{64})\.sqlite(\n|$)/)?.[1];
    expect(objectId).toBeDefined();
    worker = await startSharedWorker({
      storagePath,
      recovery: { ...recoveryOptions, phase: 'restore' },
    });

    const recover = async (operation: string, details = {}) =>
      request.post(worker.url + recoveryPath, {
        headers: await worker.recoveryHeaders(),
        data: { operation, objectId, activeVersion, activeSha, ...details },
      });
    await worker.seedRecoveryRecord(`recovery:${runId}:return`, {
      bookmark: '00000000-00000000-00000000-00000000000000000000000000000000',
      runId,
      objectId,
      activeVersion,
      activeSha,
      instanceId: crypto.randomUUID(),
      targetSchemaVersion: 3,
    });

    const paused = await recover('status');
    expect(paused.status()).toBe(200);
    const { instanceId } = await paused.json();
    expect((await read()).status()).toBe(503);
    expect((await save(unsaved)).status()).toBe(503);
    const spelling = { spelling: 'because', before: null };
    expect((await recover('inspect', spelling)).status()).toBe(409);
    expect((await recover('finalize', { runId, instanceId })).status()).toBe(204);
    await worker.close();

    worker = await startSharedWorker({
      storagePath,
      recovery: { ...recoveryOptions, phase: 'verify' },
    });
    const verification = await recover('status');
    expect(await verification.json()).toMatchObject({
      phase: 'verify',
      objectId,
      finalizedRunId: runId,
    });
    expect((await read()).status()).toBe(200);
    expect((await save(accepted)).status()).toBe(503);
    const denied = await request.post(worker.url + recoveryPath, {
      headers: await parents(),
      data: { operation: 'inspect', objectId, activeVersion, activeSha, ...spelling },
    });
    expect(denied.status()).toBe(401);
    const inspected = await recover('inspect', spelling);
    expect(inspected.status()).toBe(200);
    expect(inspected.headers()['cache-control']).toBe('private, no-store');
    expect(await inspected.json()).toMatchObject({
      status: 'inspected',
      spelling: 'because',
      word: { removed: false, reviewCard: { due: original.nextReviewAt } },
      attempts: [{ id: attemptId, sessionId, spelling: 'because', correct: true, review: false }],
      nextBefore: null,
    });
    expect(
      await (await recover('inspect', { ...spelling, spelling: 'Because' })).json()
    ).toMatchObject({
      word: null,
      attempts: [],
    });
    await worker.close();

    worker = await startSharedWorker({ storagePath });
    const restored = await (await read()).json();
    expect(restored.words).toEqual(original.words);
    expect(restored.revision).not.toBe(original.revision);
    expect((await save(accepted)).status()).toBe(409);
    expect((await save(unsaved)).status()).toBe(409);

    const fresh = { ...unsaved, revision: restored.revision };
    expect((await save(fresh)).status()).toBe(200);
    expect((await save(fresh)).status()).toBe(200);
    const afterSave = await (await read()).json();
    expect(afterSave.words.map(({ spelling }: { spelling: string }) => spelling)).toEqual([
      'because',
      'between',
    ]);
  } finally {
    await worker.close();
    await rm(storagePath, { recursive: true, force: true });
  }
});
