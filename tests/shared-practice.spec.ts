import { expect, test as base } from '@playwright/test';
import { startSharedWorker } from '../bin/local-shared-worker';
import {
  actionsPath,
  practicePath,
  type SaveResult,
  type SharedTurn,
} from '../src/shared-practice-contract';
import { addWord } from './word-list-actions';

const test = base.extend<{ worker: Awaited<ReturnType<typeof startSharedWorker>> }>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires a destructured fixture parameter.
  async worker({}, use) {
    const worker = await startSharedWorker();
    try {
      await use(worker);
    } finally {
      await worker.close();
    }
  },
});

test.beforeEach(async ({ page, worker }) => {
  await page.context().setExtraHTTPHeaders(await worker.signIn('first-parent'));
  await page.goto(worker.url);
});

test('practice keeps showing prompts and the header reports when reviews are caught up', async ({
  page,
}) => {
  const caughtUp = page.getByRole('status').filter({ hasText: 'All caught up' });
  await addWord(page, 'through');
  await addWord(page, 'thought');
  await page.getByRole('button', { name: 'Practice', exact: true }).click();

  await expect(caughtUp).toBeHidden();
  await expect(page.getByRole('heading', { name: 'through' })).toBeVisible();
  const word = page.getByRole('button', { name: 'through', exact: true });
  await word.click();
  await expect(page.getByRole('navigation')).toBeHidden();
  await word.click();
  await expect(page.getByRole('navigation')).toBeVisible();
  await expect(word).toBeFocused();
  await word.press('Enter');
  await expect(page.getByRole('navigation')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(word).toBeFocused();
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'thought' })).toBeVisible();
  await page.getByRole('button', { name: 'Incorrect', exact: true }).click();

  await expect(caughtUp).toBeVisible();
  await expect(page.getByRole('heading', { name: 'through' })).toBeVisible();
  const nextReview = caughtUp.locator('time');
  await expect(nextReview).toHaveText('in 1 minute');
  const originalDue = await nextReview.getAttribute('datetime');
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'thought' })).toBeVisible();
  await expect(nextReview).toHaveAttribute('datetime', originalDue!);
  await expect(caughtUp).toBeVisible();

  await page.getByRole('button', { name: 'Word list', exact: true }).click();
  await expect(caughtUp).toBeVisible();
  await expect(page.getByRole('list', { name: 'Spellings' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Progress' })).toHaveCount(0);
});

test('a miss in a three-word list gives the child another word before retrying', async ({
  page,
}) => {
  for (const word of ['cat', 'dog', 'fox']) await addWord(page, word);
  const practice = page.getByRole('button', { name: 'Practice', exact: true });
  await practice.click();
  for (const word of ['cat', 'dog']) {
    await expect(page.getByRole('heading', { name: word })).toBeVisible();
    await page.getByRole('button', { name: 'Correct', exact: true }).click();
  }
  await expect(page.getByRole('heading', { name: 'fox' })).toBeVisible();
  await page.getByRole('button', { name: 'Incorrect', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'cat' })).toBeVisible();
  await page.getByRole('button', { name: 'Word list', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Spellings' }).getByRole('strong')).toHaveText([
    'cat',
    'fox',
    'dog',
  ]);
  await practice.click();
  await expect(page.getByRole('heading', { name: 'cat' })).toBeVisible();
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'fox' })).toBeVisible();
});

test('practice has only reveal and marking controls and rejects old undo requests', async ({
  page,
  worker,
}) => {
  await addWord(page, 'through');
  await expect(page.getByRole('main').getByRole('button', { name: 'Practise' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Practice', exact: true }).click();
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'All caught up' })).toBeVisible();
  await expect(page.getByRole('main').getByRole('button')).toHaveText([
    'through',
    'Correct',
    'Incorrect',
  ]);

  const headers = await worker.signIn('first-parent');
  const revision = (
    (await (
      await worker.dispatchFetch(worker.url + practicePath, { headers })
    ).json()) as SharedTurn
  ).prompt!.revision;
  const response = await worker.dispatchFetch(worker.url + actionsPath, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json', Origin: worker.url },
    body: JSON.stringify({ kind: 'undo', revision }),
  });
  expect(response.status).toBe(400);
});

test('two marks from the same revision result in one save and one conflict', async ({
  page,
  worker,
}) => {
  await addWord(page, 'through');
  await addWord(page, 'thought');
  const first = await worker.signIn('first-parent');
  const second = await worker.signIn('second-parent');
  const latest = await worker.dispatchFetch(worker.url + practicePath, { headers: first });
  const turn = (await latest.json()) as SharedTurn;

  const mark = (assertion: typeof first) =>
    worker.dispatchFetch(worker.url + actionsPath, {
      method: 'POST',
      headers: { ...assertion, 'Content-Type': 'application/json', Origin: worker.url },
      body: JSON.stringify({
        kind: 'mark',
        revision: turn.prompt!.revision,
        spelling: 'through',
        outcome: 'correct',
      }),
    });
  const results = await Promise.all([mark(first), mark(second)]);
  expect(results.map(({ status }) => status).sort()).toEqual([200, 409]);
  expect(await worker.database.prepare('SELECT count(*) FROM attempts').first('count(*)')).toBe(1);
  const views = (await Promise.all(
    results.map((result) => result.json())
  )) as SaveResult<SharedTurn>[];
  for (const result of views) {
    expect(result).toMatchObject({ view: { prompt: { spelling: 'thought' } } });
    expect(result).not.toHaveProperty('view.words');
  }
});

test('a failed attempt insert also rolls back the card update', async ({ page, worker }) => {
  await addWord(page, 'through');
  await page.getByRole('button', { name: 'Practice', exact: true }).click();
  await worker.database
    .prepare(
      "CREATE TRIGGER fail_history BEFORE INSERT ON attempts BEGIN SELECT RAISE(ABORT,'history unavailable'); END"
    )
    .run();
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  await expect(page.getByText('The save could not be confirmed.', { exact: false })).toBeVisible();
  expect(await worker.database.prepare('SELECT card, due FROM words').first()).toEqual({
    card: null,
    due: null,
  });
  expect(await worker.database.prepare('SELECT count(*) AS n FROM attempts').first('n')).toBe(0);
});

test('the Worker requires a current Access assertion and same-origin writes', async ({
  worker,
}) => {
  const url = worker.url + practicePath;
  expect((await worker.dispatchFetch(url)).status).toBe(401);
  for (const headers of [
    await worker.signIn('parent', 'wrong-audience'),
    await worker.signIn('parent', worker.audience, '1 second ago'),
  ]) {
    expect((await worker.dispatchFetch(url, { headers })).status).toBe(401);
  }
  const valid = await worker.signIn('parent');
  expect(
    (await worker.dispatchFetch(worker.url + '/api/maintenance/recovery', { headers: valid }))
      .status
  ).toBe(404);
  expect((await worker.dispatchFetch(url, { headers: valid })).status).toBe(200);
  const crossOrigin = await worker.dispatchFetch(worker.url + actionsPath, {
    method: 'POST',
    headers: { ...valid, Origin: 'https://different.example' },
  });
  expect(crossOrigin.status).toBe(403);
});

test('only the pinned service can exercise reads and it receives no practice data', async ({
  page,
  worker,
}) => {
  await addWord(page, 'private');
  const headers = await worker.signIn('local-monitor', worker.audience, '10m', true);
  for (const path of [practicePath, practicePath + '/words']) {
    const response = await worker.dispatchFetch(worker.url + path, { headers });
    expect(await response.json()).toEqual({ ok: true });
    for (const invalid of [
      await worker.signIn('other', worker.audience, '10m', true),
      await worker.signIn('local-monitor', 'other', '10m', true),
      await worker.signIn('local-monitor', worker.audience, '1 second ago', true),
    ])
      expect((await worker.dispatchFetch(worker.url + path, { headers: invalid })).status).toBe(
        401
      );
  }
  for (const path of [actionsPath, practicePath + '/words']) {
    expect(
      (
        await worker.dispatchFetch(worker.url + path, {
          method: 'POST',
          headers: { ...headers, Origin: worker.url },
          body: JSON.stringify({ kind: 'add word', spelling: 'bad' }),
        })
      ).status
    ).toBe(401);
  }
});
