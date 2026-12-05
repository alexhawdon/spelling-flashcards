import { expect, test, type Locator, type Page } from '@playwright/test';
import { addWord } from './word-list-actions';

const practiceTime = '2026-11-25T12:00:00';

async function markWord(page: Page, mark: 'Correct' | 'Incorrect') {
  await page.getByRole('button', { name: mark, exact: true }).click();
}

async function markCorrectInOrder(page: Page, spellings: string[]) {
  for (const spelling of spellings) {
    await expect(page.getByRole('heading', { name: spelling, exact: true })).toBeVisible();
    await markWord(page, 'Correct');
  }
}

async function abortNextSave(page: Page) {
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      IDBObjectStore.prototype.put = put;
      const request = put.call(this, value, key);
      request.addEventListener('success', () => this.transaction.abort(), { once: true });
      return request;
    };
  });
}

async function clickRetryTwice(retry: Locator) {
  await retry.evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
}

test('resumes an unfinished session and undoes a marked attempt and its next review', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date(practiceTime));
  await page.goto('/');
  await addWord(page, 'because');
  await addWord(page, 'friend');

  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'because' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Show', exact: true })).toBeVisible();
  await markWord(page, 'Correct');
  await expect(page.getByRole('heading', { name: 'friend' })).toBeVisible();

  await page.reload();
  await page.getByRole('button', { name: 'Resume session' }).click();
  await expect(page.getByRole('heading', { name: 'friend' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Show', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('heading', { name: 'because' })).toBeVisible();
  await expect(page.getByText('Read aloud')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Incorrect', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Finish session' }).click();

  await expect(page.getByRole('heading', { name: 'Word list' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Last session' })).toBeHidden();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'because' })).toBeVisible();
  await markWord(page, 'Incorrect');
  await expect(page.getByRole('heading', { name: 'friend' })).toBeVisible();
  await page.getByRole('button', { name: 'Show', exact: true }).click();
  await page.getByRole('button', { name: 'friend', exact: true }).click();
  await markWord(page, 'Correct');
  await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();
  await expect(page.getByText('1 of 2 correct')).toBeVisible();
  const nextReview = page.getByText(/^Next review/).locator('time');
  const reviewTime = new Date('2026-11-25T12:01:00');
  await expect(nextReview).toBeVisible();
  await expect(nextReview).toHaveAttribute('datetime', reviewTime.toISOString());
  const undo = page.getByRole('button', { name: 'Undo' });
  await expect(undo).toBeVisible();
  await page.getByRole('button', { name: 'Finish session' }).click();
  const lastSession = page.getByRole('region', { name: 'Last session' });
  await expect(lastSession.getByText('1 of 2 correct')).toBeVisible();

  await page.reload();
  await expect(lastSession.getByText('1 of 2 correct')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Spellings' }).getByRole('strong')).toHaveText([
    'friend',
    'because',
  ]);
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();
  await expect(page.getByText('1 of 2 correct')).toBeHidden();
  await expect(nextReview).toBeVisible();
  await expect(nextReview).toHaveAttribute('datetime', reviewTime.toISOString());
  await expect(undo).toBeHidden();
  await page.getByRole('button', { name: 'Finish session' }).click();

  await page.clock.setFixedTime(reviewTime);
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'because' })).toBeVisible();
  await markWord(page, 'Correct');
  await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();
});

test('resumes the word-only reveal and returns to the prompt when tapped in landscape', async ({
  page,
}) => {
  await page.goto('/');
  await addWord(page, 'there', 'Put it over there.');
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'there' })).toBeVisible();

  await page.reload();
  await page.getByRole('button', { name: 'Resume session' }).click();
  await expect(page.getByText('Put it over there.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Correct', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Undo' })).toBeHidden();
  const promptSize = await page
    .getByRole('heading', { name: 'there' })
    .evaluate((heading) => parseFloat(getComputedStyle(heading).fontSize));
  await page.getByRole('button', { name: 'Show', exact: true }).click();
  const revealedWord = page.getByRole('button', { name: 'there', exact: true });
  await expect(revealedWord).toBeVisible();
  expect(
    await revealedWord.evaluate((button) => parseFloat(getComputedStyle(button).fontSize))
  ).toBeGreaterThan(promptSize);
  await expect(page.getByRole('banner')).toBeHidden();
  await expect(page.getByRole('main')).toHaveText('there', { useInnerText: true });

  await page.reload();
  await page.setViewportSize({ width: 844, height: 390 });
  await page.getByRole('button', { name: 'Resume session' }).click();
  await expect(revealedWord).toBeVisible();
  await expect(page.getByRole('button', { name: 'Finish session' })).toBeHidden();
  await page.touchscreen.tap(20, 20);
  await expect(page.getByRole('heading', { name: 'there' })).toBeVisible();
  await expect(page.getByText('Put it over there.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Show', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Incorrect', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Undo' })).toBeHidden();
  await page.getByRole('button', { name: 'Finish session' }).click();
  await expect(page.getByRole('heading', { name: 'Word list' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Last session' })).toBeHidden();
});

test('supports standalone display and offers session fullscreen where available', async ({
  page,
}) => {
  await page.goto('/');
  const manifestUrl = await page.locator('link[rel="manifest"]').getAttribute('href');
  expect(manifestUrl).toBeTruthy();
  const manifest = await page.request.get(manifestUrl!);
  await expect(manifest).toBeOK();
  expect(await manifest.json()).toMatchObject({ display: 'standalone' });

  await addWord(page, 'maple');
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'maple' })).toBeVisible();
  const fullscreen = page.getByRole('button', { name: 'Full screen', exact: true });
  if (!(await page.evaluate(() => document.fullscreenEnabled))) {
    await expect(fullscreen).toBeHidden();
    return;
  }
  await fullscreen.click();
  const exitFullscreen = page.getByRole('button', { name: 'Exit full screen', exact: true });
  await expect(exitFullscreen).toBeVisible();

  await page.getByRole('button', { name: 'Show', exact: true }).click();
  await page.getByRole('button', { name: 'maple', exact: true }).click();
  await expect(exitFullscreen).toBeVisible();
  await page.getByRole('button', { name: 'Finish session' }).click();
  await expect(page.getByRole('heading', { name: 'Word list' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);
});

test('resumes with a new word and leaves a marked word out even when due again', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date(practiceTime));
  await page.goto('/');
  await addWord(page, 'because');
  await page.getByRole('button', { name: 'Start session' }).click();
  await markWord(page, 'Correct');
  const caughtUp = page.getByRole('heading', { name: 'All caught up' });
  const nextReview = page.getByText(/^Next review/);
  const resume = page.getByRole('button', { name: 'Resume session' });
  await expect(caughtUp).toBeVisible();
  await expect(nextReview).toBeVisible();

  await page.clock.setFixedTime(new Date('2026-11-25T12:10:00'));
  await page.reload();
  await resume.click();
  await expect(caughtUp).toBeVisible();
  await expect(nextReview).toBeHidden();

  await page.reload();
  await addWord(page, 'friend');
  await resume.click();
  await expect(page.getByRole('heading', { name: 'friend' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
  await markWord(page, 'Correct');
  await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();
});

test('practises one recent word then two older words and keeps that order after resuming', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-11-17T12:00:00'));
  await page.goto('/');
  for (const spelling of ['friend', 'because', 'would', 'could', 'should']) {
    await addWord(page, spelling);
  }
  const start = page.getByRole('button', { name: 'Start session' });
  await start.click();
  await expect(page.getByRole('heading', { name: 'friend', exact: true })).toBeVisible();
  await markWord(page, 'Correct');
  await expect(page.getByRole('heading', { name: 'because', exact: true })).toBeVisible();
  await markWord(page, 'Incorrect');
  await expect(page.getByRole('heading', { name: 'would', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Finish session' }).click();

  await page.clock.setFixedTime(new Date(practiceTime));
  await addWord(page, 'through');
  await addWord(page, 'enough');

  await start.click();
  await markCorrectInOrder(page, ['through', 'because']);
  const nextWord = page.getByRole('heading', { name: 'friend', exact: true });
  await expect(nextWord).toBeVisible();
  await page.getByRole('button', { name: 'Show', exact: true }).click();
  await expect(page.getByRole('button', { name: 'friend', exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Resume session' }).click();
  await page.getByRole('button', { name: 'friend', exact: true }).click();

  await markCorrectInOrder(page, ['friend', 'enough', 'would', 'could', 'should']);
  await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();
  await expect(page.getByText('7 of 7 correct')).toBeVisible();
});

test('the rolling seven-day window excludes its boundary and practice continues with recent words', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-11-18T12:00:00.000Z'));
  await page.goto('/');
  await addWord(page, 'because');
  await page.clock.setFixedTime(new Date('2026-11-18T12:00:00.001Z'));
  await addWord(page, 'friend');
  await page.clock.setFixedTime(new Date('2026-11-25T12:00:00.000Z'));
  await addWord(page, 'through');
  await addWord(page, 'enough');

  await page.getByRole('button', { name: 'Start session' }).click();
  await markCorrectInOrder(page, ['friend', 'because', 'through', 'enough']);
  await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();
});

for (const restoreBy of ['adding it', 'editing another word'] as const) {
  test(`a word restored by ${restoreBy} gets recent priority when its review is due`, async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date('2026-11-17T12:00:00'));
    await page.goto('/');
    await addWord(page, 'through');
    await addWord(page, 'because');

    await page.clock.setFixedTime(new Date(practiceTime));
    const start = page.getByRole('button', { name: 'Start session' });
    const finish = page.getByRole('button', { name: 'Finish session' });
    await start.click();
    await expect(page.getByRole('heading', { name: 'through', exact: true })).toBeVisible();
    await markWord(page, 'Correct');
    await expect(page.getByRole('heading', { name: 'because', exact: true })).toBeVisible();
    await markWord(page, 'Incorrect');
    await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();
    await finish.click();
    await addWord(page, 'enough');

    const editThrough = page.getByRole('button', { name: 'Edit through', exact: true });
    await editThrough.click();
    await page.getByRole('button', { name: 'Remove word', exact: true }).click();
    await expect(editThrough).toBeHidden();
    if (restoreBy === 'adding it') {
      await addWord(page, 'through');
    } else {
      await addWord(page, 'threw');
      await page.getByRole('button', { name: 'Edit threw', exact: true }).click();
      await page.getByRole('textbox', { name: 'Spelling', exact: true }).fill('through');
      await page.getByRole('button', { name: 'Save changes' }).click();
      await expect(editThrough).toBeVisible();
    }
    await page.clock.setFixedTime(new Date('2026-11-25T12:09:59.999'));
    await start.click();
    await expect(page.getByRole('heading', { name: 'enough', exact: true })).toBeVisible();
    await finish.click();

    await page.clock.setFixedTime(new Date('2026-11-25T12:10:00'));
    await start.click();
    await expect(page.getByRole('heading', { name: 'through', exact: true })).toBeVisible();
    await markWord(page, 'Correct');
    await expect(page.getByRole('heading', { name: 'because', exact: true })).toBeVisible();
  });
}

test('requires a trimmed spelling and distinguishes capitalisation and accents', async ({
  page,
}) => {
  await page.goto('/');
  const spelling = page.getByRole('textbox', { name: 'Spelling', exact: true });
  await spelling.fill('   ');
  await page.getByRole('button', { name: 'Add word' }).click();
  await expect(page.getByText('Enter a spelling.')).toBeVisible();

  await addWord(page, '  Café  ');
  await spelling.fill('Café');
  await page.getByRole('button', { name: 'Add word' }).click();
  await expect(page.getByText('That spelling is already on your word list.')).toBeVisible();

  await addWord(page, 'café');
  await addWord(page, 'Cafe');
  await expect(page.getByRole('list', { name: 'Spellings' }).getByRole('strong')).toHaveText([
    'Cafe',
    'café',
    'Café',
  ]);
});

test('re-marking an undone review attempt uses the earlier FSRS state', async ({ page }) => {
  await page.clock.setFixedTime(new Date(practiceTime));
  await page.goto('/');
  await addWord(page, 'thought');
  await page.getByRole('button', { name: 'Start session' }).click();
  await markWord(page, 'Correct');
  await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();
  await page.getByRole('button', { name: 'Finish session' }).click();
  await expect(
    page.getByRole('region', { name: 'Last session' }).getByText('1 of 1 correct')
  ).toBeVisible();

  await page.clock.setFixedTime(new Date('2026-11-25T12:10:00'));
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'thought' })).toBeVisible();
  await markWord(page, 'Incorrect');
  await expect(page.getByText('0 of 1 correct')).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('heading', { name: 'thought' })).toBeVisible();
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  await expect(page.getByText('1 of 1 correct')).toBeVisible();
  await page.getByRole('button', { name: 'Finish session' }).click();
  await expect(page.getByRole('heading', { name: 'Word list' })).toBeVisible();

  await page.clock.setFixedTime(new Date('2026-11-25T12:20:00'));
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();
});

test('an aborted mark or undo keeps the previous attempt and review state together', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date(practiceTime));
  await page.goto('/');
  await addWord(page, 'through');
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'through' })).toBeVisible();

  const saveError = page.getByRole('alert').getByText(/could not be saved/);
  await abortNextSave(page);
  await markWord(page, 'Correct');
  await expect(saveError).toBeVisible();
  await expect(page.getByRole('heading', { name: 'through' })).toBeVisible();

  await page.reload();
  await page.getByRole('button', { name: 'Resume session' }).click();
  await expect(page.getByRole('heading', { name: 'through' })).toBeVisible();
  await page.getByRole('button', { name: 'Finish session' }).click();
  await expect(page.getByRole('heading', { name: 'Word list' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Last session' })).toBeHidden();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'through' })).toBeVisible();
  await markWord(page, 'Correct');
  await expect(page.getByText('1 of 1 correct')).toBeVisible();
  const nextReview = page.getByText(/^Next review/);
  const review = await nextReview.innerText();

  await abortNextSave(page);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(saveError).toBeVisible();
  await expect(page.getByText('1 of 1 correct')).toBeVisible();
  await expect(nextReview).toHaveText(review);

  await page.reload();
  await page.getByRole('button', { name: 'Resume session' }).click();
  await expect(page.getByText('1 of 1 correct')).toBeVisible();
  await expect(nextReview).toHaveText(review);
  await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
});

test('retries a failed mark and restores just one attempt and review after reload', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date(practiceTime));
  await page.goto('/');
  await addWord(page, 'through');
  await page.getByRole('button', { name: 'Start session' }).click();
  const word = page.getByRole('heading', { name: 'through', exact: true });
  await expect(word).toBeVisible();

  const saveError = page.getByRole('alert').getByText('The incorrect mark could not be saved.');
  const retry = page.getByRole('button', { name: 'Retry', exact: true });
  await abortNextSave(page);
  await markWord(page, 'Incorrect');
  await expect(saveError).toBeVisible();
  await expect(retry).toBeVisible();
  await expect(word).toBeVisible();
  await expect(page.getByText('Read aloud')).toBeVisible();

  await abortNextSave(page);
  await retry.click();
  await expect(retry).toBeEnabled();
  await expect(word).toBeVisible();
  await expect(saveError).toBeVisible();

  await page.clock.setFixedTime(new Date('2026-11-25T12:00:30'));
  await clickRetryTwice(retry);
  const caughtUp = page.getByRole('heading', { name: 'All caught up' });
  const result = page.getByText('0 of 1 correct');
  const nextReview = page.getByText(/^Next review/).locator('time');
  const scheduledReview = new Date('2026-11-25T12:01:00').toISOString();
  await expect(caughtUp).toBeVisible();
  await expect(retry).toBeHidden();
  await expect(result).toBeVisible();
  await expect(nextReview).toHaveAttribute('datetime', scheduledReview);

  await page.reload();
  await page.getByRole('button', { name: 'Resume session' }).click();
  await expect(caughtUp).toBeVisible();
  await expect(result).toBeVisible();
  await expect(nextReview).toHaveAttribute('datetime', scheduledReview);
});

for (const [otherWord, scenario] of [
  [false, 'the session would have caught up'],
  [true, 'a new word would have been next'],
] as const) {
  test(`retry advances to a newly due word when ${scenario}`, async ({ page }) => {
    await page.clock.setFixedTime(new Date(practiceTime));
    await page.goto('/');
    await addWord(page, 'because');
    const start = page.getByRole('button', { name: 'Start session' });
    await start.click();
    await markWord(page, 'Correct');
    await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();
    await page.getByRole('button', { name: 'Finish session' }).click();

    await page.clock.setFixedTime(new Date('2026-11-25T12:05:00'));
    await addWord(page, 'through');
    if (otherWord) await addWord(page, 'enough');
    await start.click();
    const currentWord = page.getByRole('heading', { name: 'through', exact: true });
    await expect(currentWord).toBeVisible();
    await abortNextSave(page);
    await markWord(page, 'Correct');
    const retry = page.getByRole('button', { name: 'Retry', exact: true });
    await expect(retry).toBeVisible();
    await expect(currentWord).toBeVisible();

    await page.clock.setFixedTime(new Date('2026-11-25T12:10:00'));
    await retry.click();
    const dueWord = page.getByRole('heading', { name: 'because', exact: true });
    await expect(dueWord).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: 'Resume session' }).click();
    await expect(dueWord).toBeVisible();
  });
}

test('retries a failed undo and restores the previous attempt state and review schedule', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date(practiceTime));
  await page.goto('/');
  await addWord(page, 'through');
  const start = page.getByRole('button', { name: 'Start session' });
  const finish = page.getByRole('button', { name: 'Finish session' });
  const word = page.getByRole('heading', { name: 'through', exact: true });
  const caughtUp = page.getByRole('heading', { name: 'All caught up' });
  await start.click();
  await markWord(page, 'Correct');
  await expect(caughtUp).toBeVisible();
  await finish.click();
  await expect(start).toBeVisible();

  await page.clock.setFixedTime(new Date('2026-11-25T12:10:00'));
  await start.click();
  await expect(word).toBeVisible();
  await markWord(page, 'Incorrect');
  const result = page.getByText('0 of 1 correct');
  const nextReview = page.getByText(/^Next review/).locator('time');
  await expect(result).toBeVisible();
  await expect(nextReview).toBeVisible();
  const scheduledReview = (await nextReview.getAttribute('datetime'))!;

  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  const retry = page.getByRole('button', { name: 'Retry', exact: true });
  const saveError = page.getByRole('alert').getByText('Undo could not be saved.');
  await abortNextSave(page);
  await undo.click();
  await expect(saveError).toBeVisible();
  await expect(retry).toBeVisible();
  await expect(caughtUp).toBeVisible();
  await expect(result).toBeVisible();
  await expect(nextReview).toHaveAttribute('datetime', scheduledReview);

  await abortNextSave(page);
  await retry.click();
  await expect(retry).toBeEnabled();
  await expect(caughtUp).toBeVisible();
  await expect(result).toBeVisible();
  await expect(nextReview).toHaveAttribute('datetime', scheduledReview);

  await clickRetryTwice(retry);
  await expect(word).toBeVisible();
  await expect(page.getByText('Read aloud')).toBeVisible();
  await expect(undo).toBeHidden();
  await expect(retry).toBeHidden();
  await page.reload();
  await page.getByRole('button', { name: 'Resume session' }).click();
  await expect(word).toBeVisible();
  await expect(undo).toBeHidden();

  await markWord(page, 'Correct');
  await expect(page.getByText('1 of 1 correct')).toBeVisible();
  await finish.click();
  await expect(start).toBeVisible();
  await page.clock.setFixedTime(new Date('2026-11-25T12:20:00'));
  await start.click();
  await expect(caughtUp).toBeVisible();
});

test('retry preserves an attempt saved in another tab', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date(practiceTime));
  await page.goto('/');
  await addWord(page, 'through');
  await page.getByRole('button', { name: 'Start session' }).click();
  const word = page.getByRole('heading', { name: 'through', exact: true });
  await expect(word).toBeVisible();

  await abortNextSave(page);
  await markWord(page, 'Incorrect');
  const retry = page.getByRole('button', { name: 'Retry', exact: true });
  await expect(retry).toBeVisible();

  const otherTab = await context.newPage();
  await otherTab.clock.setFixedTime(new Date(practiceTime));
  await otherTab.goto('/');
  await otherTab.getByRole('button', { name: 'Resume session' }).click();
  await markWord(otherTab, 'Correct');
  await expect(otherTab.getByText('1 of 1 correct')).toBeVisible();

  await retry.click();
  await expect(
    page
      .getByRole('alert')
      .getByText('Practice changed in another tab. Reload this page to continue.')
  ).toBeVisible();
  await expect(word).toBeVisible();
  await expect(retry).toBeHidden();
  await page.reload();
  await page.getByRole('button', { name: 'Resume session' }).click();
  await expect(page.getByText('1 of 1 correct')).toBeVisible();
  await expect(page.getByText(/^Next review/).locator('time')).toHaveAttribute(
    'datetime',
    new Date('2026-11-25T12:10:00').toISOString()
  );
});
