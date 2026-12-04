import { expect, test, type Page } from '@playwright/test';

const practiceTime = '2026-11-25T12:00:00';

async function addWord(page: Page, spelling: string, sentence = '') {
  await page.getByRole('textbox', { name: 'Spelling', exact: true }).fill(spelling);
  await page.getByRole('textbox', { name: /Prompt sentence/ }).fill(sentence);
  await page.getByRole('button', { name: 'Add word' }).click();
  await expect(page.getByRole('list', { name: 'Spellings' })
    .getByText(spelling.trim(), { exact: true })).toBeVisible();
}

test('shows the newest words first and labels words added in the last seven days', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-18T12:00:00Z'));
  await page.goto('/');
  await addWord(page, 'because');
  await page.clock.setFixedTime(new Date('2026-11-24T12:00:00Z'));
  await addWord(page, 'through');
  await addWord(page, 'enough');

  const list = page.getByRole('list', { name: 'Spellings' });
  const recentlyAdded = list.getByRole('listitem').filter({
    has: page.getByText('Last 7 days', { exact: true }),
  });
  await expect(list.getByRole('strong')).toHaveText(['enough', 'through', 'because']);
  await expect(recentlyAdded.getByRole('strong')).toHaveText(['enough', 'through', 'because']);

  await page.clock.setFixedTime(new Date('2026-11-25T12:00:00Z'));
  await page.reload();
  await expect(list.getByRole('strong')).toHaveText(['enough', 'through', 'because']);
  await expect(recentlyAdded.getByRole('strong')).toHaveText(['enough', 'through']);
  await expect(recentlyAdded.getByText('Last 7 days', { exact: true }).first()).toBeVisible();

  await page.getByRole('button', { name: 'Edit because', exact: true }).click();
  await page.getByRole('button', { name: 'Remove word', exact: true }).click();
  await expect(list.getByRole('strong')).toHaveText(['enough', 'through']);
  await addWord(page, 'because');
  await expect(recentlyAdded.getByRole('strong')).toHaveText(['because', 'enough', 'through']);
});

test('editing a prompt sentence keeps the marked attempt and next review', async ({ page }) => {
  await page.clock.setFixedTime(new Date(practiceTime));
  await page.goto('/');
  await addWord(page, 'there', 'Put it over there.');

  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByText('Read aloud', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'there', exact: true })).toBeVisible();
  await expect(page.getByText('Put it over there.')).toBeVisible();
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  const nextReview = page.getByText(/^Next review/);
  await expect(nextReview).toBeVisible();
  const scheduledReview = await nextReview.innerText();
  await page.getByRole('button', { name: 'Finish session' }).click();

  await page.getByRole('button', { name: 'Edit there', exact: true }).click();
  const promptSentence = page.getByRole('textbox', { name: /Prompt sentence/ });
  await expect(promptSentence).toHaveValue('Put it over there.');
  await promptSentence.fill('Are we there yet?');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Are we there yet?')).toBeVisible();

  await page.reload();
  await expect(page.getByRole('region', { name: 'Last session' })).toContainText('1 of 1 correct');
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();
  await expect(nextReview).toHaveText(scheduledReview);
  await page.getByRole('button', { name: 'Finish session' }).click();

  await page.clock.setFixedTime(new Date('2026-11-25T12:10:00'));
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByText('Read aloud', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'there', exact: true })).toBeVisible();
  await expect(page.getByText('Are we there yet?')).toBeVisible();
});

test('rejects an active duplicate and corrects a new word in place', async ({ page }) => {
  await page.goto('/');
  await addWord(page, 'caff');
  await addWord(page, 'Café');
  await addWord(page, 'cafe');
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'caff', exact: true })).toBeVisible();
  await page.reload();

  const spellings = page.getByRole('list', { name: 'Spellings' }).getByRole('strong');
  await page.getByRole('button', { name: 'Edit caff', exact: true }).click();
  const spelling = page.getByRole('textbox', { name: 'Spelling', exact: true });
  const save = page.getByRole('button', { name: 'Save changes' });
  await spelling.fill('  Café  ');
  await save.click();
  await expect(page.getByRole('alert').filter({ hasText: 'That spelling is already on your word list.' })).toBeVisible();
  await expect(spellings).toHaveText(['cafe', 'Café', 'caff']);

  await spelling.fill('  café  ');
  await save.click();
  await expect(spellings).toHaveText(['cafe', 'Café', 'café']);
  await page.getByRole('button', { name: 'Resume session' }).click();
  await expect(page.getByRole('heading', { name: 'café', exact: true })).toBeVisible();
});

test('changing a practised spelling starts it fresh and re-adding the original restores its review', async ({ page }) => {
  await page.clock.setFixedTime(new Date(practiceTime));
  await page.goto('/');
  await addWord(page, 'loose');
  const start = page.getByRole('button', { name: 'Start session' });
  const finish = page.getByRole('button', { name: 'Finish session' });
  const nextReview = page.getByText(/^Next review/);
  await start.click();
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  await expect(nextReview).toBeVisible();
  const originalReview = await nextReview.innerText();
  await finish.click();

  await page.getByRole('button', { name: 'Edit loose', exact: true }).click();
  await page.getByRole('textbox', { name: 'Spelling', exact: true }).fill('lose');
  await page.getByRole('button', { name: 'Save changes' }).click();
  const spellings = page.getByRole('list', { name: 'Spellings' }).getByRole('strong');
  await expect(spellings).toHaveText(['lose']);
  await expect(page.getByRole('region', { name: 'Last session' })).toContainText('1 of 1 correct');
  await page.clock.setFixedTime(new Date('2026-11-25T12:01:00'));
  await start.click();
  await expect(page.getByRole('heading', { name: 'lose', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  await expect(nextReview).toBeVisible();
  await expect(nextReview).not.toHaveText(originalReview);
  await finish.click();
  await expect(start).toBeVisible();

  await page.reload();
  await addWord(page, '  loose  ');
  await expect(spellings).toHaveText(['loose', 'lose']);
  await start.click();
  await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();
  await expect(nextReview).toHaveText(originalReview);
  await finish.click();

  await page.clock.setFixedTime(new Date('2026-11-25T12:10:00'));
  await start.click();
  await expect(page.getByRole('heading', { name: 'loose', exact: true })).toBeVisible();
});

test('removes a word from practice and restores its scheduled review by editing another spelling', async ({ page }) => {
  await page.clock.setFixedTime(new Date(practiceTime));
  await page.goto('/');
  await addWord(page, 'through');
  const start = page.getByRole('button', { name: 'Start session' });
  const finish = page.getByRole('button', { name: 'Finish session' });
  const nextReview = page.getByText(/^Next review/);
  await start.click();
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  await expect(nextReview).toBeVisible();
  const originalReview = await nextReview.innerText();
  await finish.click();

  await page.getByRole('button', { name: 'Edit through', exact: true }).click();
  await page.getByRole('button', { name: 'Remove word', exact: true }).click();
  await expect(start).toBeDisabled();
  await expect(page.getByRole('region', { name: 'Last session' })).toContainText('1 of 1 correct');

  await addWord(page, 'threw');
  await page.clock.setFixedTime(new Date('2026-11-25T12:01:00'));
  await start.click();
  await expect(page.getByRole('heading', { name: 'threw', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Incorrect', exact: true }).click();
  await finish.click();

  await page.getByRole('button', { name: 'Edit threw', exact: true }).click();
  await page.getByRole('textbox', { name: 'Spelling', exact: true }).fill('  through  ');
  await page.getByRole('button', { name: 'Save changes' }).click();
  const spellings = page.getByRole('list', { name: 'Spellings' }).getByRole('strong');
  await expect(spellings).toHaveText(['through']);
  await page.reload();
  await start.click();
  await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();
  await expect(nextReview).toHaveText(originalReview);
  await finish.click();

  await page.clock.setFixedTime(new Date('2026-11-25T12:10:00'));
  await start.click();
  await expect(page.getByRole('heading', { name: 'through', exact: true })).toBeVisible();
});

for (const restoreBy of ['adding it', 'editing another word'] as const) {
  test(`a spelling restored by ${restoreBy} keeps its attempt in an unfinished session`, async ({ page }) => {
    await page.clock.setFixedTime(new Date(practiceTime));
    await page.goto('/');
    await addWord(page, 'loose');
    await page.getByRole('button', { name: 'Start session' }).click();
    await page.getByRole('button', { name: 'Correct', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();
    await page.reload();

    const spelling = page.getByRole('textbox', { name: 'Spelling', exact: true });
    const save = page.getByRole('button', { name: 'Save changes' });
    await page.getByRole('button', { name: 'Edit loose', exact: true }).click();
    await spelling.fill('lose');
    await save.click();
    await expect(page.getByRole('button', { name: 'Edit lose', exact: true })).toBeVisible();

    if (restoreBy === 'adding it') {
      await addWord(page, 'loose');
    } else {
      await addWord(page, 'loosen');
      await page.getByRole('button', { name: 'Edit loosen', exact: true }).click();
      await spelling.fill('loose');
      await save.click();
      await expect(page.getByRole('button', { name: 'Edit loose', exact: true })).toBeVisible();
    }

    await page.clock.setFixedTime(new Date('2026-11-25T12:10:00'));
    await page.getByRole('button', { name: 'Resume session' }).click();
    await expect(page.getByRole('heading', { name: 'lose', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Incorrect', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();
    await expect(page.getByText('1 of 2 correct')).toBeVisible();
  });
}

test('resuming a session and undoing an attempt both skip removed words', async ({ page }) => {
  await page.clock.setFixedTime(new Date(practiceTime));
  await page.goto('/');
  await addWord(page, 'because');
  await addWord(page, 'friend');
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'because' })).toBeVisible();
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'friend' })).toBeVisible();
  await page.reload();

  for (const spelling of ['friend', 'because']) {
    await page.getByRole('button', { name: `Edit ${spelling}`, exact: true }).click();
    await page.getByRole('button', { name: 'Remove word', exact: true }).click();
    await expect(page.getByRole('button', { name: `Edit ${spelling}`, exact: true })).toBeHidden();
  }
  await page.getByRole('button', { name: 'Resume session' }).click();
  const caughtUp = page.getByRole('heading', { name: 'All caught up' });
  await expect(caughtUp).toBeVisible();
  await expect(page.getByText('1 of 1 correct')).toBeVisible();

  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('button', { name: 'Undo' })).toBeHidden();
  await expect(caughtUp).toBeVisible();
  await page.getByRole('button', { name: 'Finish session' }).click();
  await expect(page.getByRole('region', { name: 'Last session' })).toBeHidden();

  await addWord(page, 'school');
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'school', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  await expect(caughtUp).toBeVisible();
  await page.getByRole('button', { name: 'Finish session' }).click();

  await addWord(page, 'because');
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'because' })).toBeVisible();
});
