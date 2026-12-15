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

test('marks go straight to the next prompt and practice continues after caught up', async ({
  page,
}) => {
  await addWord(page, 'through', 'Walk through the gate.');
  await addWord(page, 'thought');
  await page.getByRole('button', { name: 'Practice', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'through' })).toBeVisible();
  await expect(page.getByText('Walk through the gate.')).toBeVisible();
  await page.getByRole('button', { name: 'Show', exact: true }).click();
  await page.getByRole('button', { name: 'through', exact: true }).click();
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'thought' })).toBeVisible();
  await page.getByRole('button', { name: 'Incorrect', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();
  const nextReview = page.locator('#next-review time');
  await expect(nextReview).toBeVisible();
  const originalDue = await nextReview.getAttribute('datetime');
  await page.getByRole('button', { name: 'Keep practising' }).click();
  await expect(page.getByRole('heading', { name: 'thought' })).toBeVisible();
  await expect(page.getByText('All caught up · Early review')).toBeVisible();
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  await expect(nextReview).not.toHaveAttribute('datetime', originalDue!);
  await expect(page.getByRole('heading', { name: /through|thought/ })).toBeVisible();
  await expect(page.getByText('All caught up · Early review')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Keep practising' })).toBeHidden();

  await page.getByRole('button', { name: 'Progress', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Weekly review accuracy' })).toBeVisible();
  await expect(page.getByText('1 of 1 correct')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Session history' })).toHaveCount(0);
});

test('another parent can undo the last mark and re-mark the word', async ({
  page,
  browser,
  worker,
}) => {
  await addWord(page, 'through');
  await page.getByRole('button', { name: 'Practice', exact: true }).click();
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();

  const secondParent = await browser.newContext({
    extraHTTPHeaders: await worker.signIn('second-parent'),
  });
  try {
    const other = await secondParent.newPage();
    await other.goto(worker.url);
    await other.getByRole('button', { name: 'Practice', exact: true }).click();
    await other.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(other.getByRole('heading', { name: 'through' })).toBeVisible();
    await expect(other.getByRole('button', { name: 'Undo', exact: true })).toBeHidden();
    await other.getByRole('button', { name: 'Incorrect', exact: true }).click();
    await expect(other.getByRole('heading', { name: 'All caught up' })).toBeVisible();
    await other.getByRole('button', { name: 'Progress', exact: true }).click();
    await expect(other.getByText('Practise a review word to see your progress.')).toBeVisible();
  } finally {
    await secondParent.close();
  }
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
        revision: turn.revision,
        spelling: 'through',
        outcome: 'correct',
      }),
    });
  const results = await Promise.all([mark(first), mark(second)]);
  expect(results.map(({ status }) => status).sort()).toEqual([200, 409]);
  const views = (await Promise.all(
    results.map((result) => result.json())
  )) as SaveResult<SharedTurn>[];
  for (const result of views) {
    expect(result).toMatchObject({ view: { prompt: { spelling: 'thought' } } });
    expect(result).not.toHaveProperty('view.words');
  }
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
  expect((await worker.dispatchFetch(url, { headers: valid })).status).toBe(200);
  const crossOrigin = await worker.dispatchFetch(worker.url + actionsPath, {
    method: 'POST',
    headers: { ...valid, Origin: 'https://different.example' },
  });
  expect(crossOrigin.status).toBe(403);
});
