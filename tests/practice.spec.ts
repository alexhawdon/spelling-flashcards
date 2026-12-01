import { expect, test, type Page } from '@playwright/test';

const practiceTime = '2026-11-25T12:00:00';

async function addWord(page: Page, spelling: string) {
  await page.getByRole('textbox', { name: 'Spelling', exact: true }).fill(spelling);
  await page.getByRole('button', { name: 'Add word' }).click();
  await expect(page.getByRole('list', { name: 'Spellings' })
    .getByText(spelling.trim(), { exact: true })).toBeVisible();
}

async function revealAndMark(page: Page, mark: 'Correct' | 'Incorrect') {
  await page.getByRole('button', { name: 'Show spelling' }).click();
  await page.getByRole('button', { name: mark, exact: true }).click();
}

test('resumes an unfinished session and undoes a marked attempt and its next review', async ({ page }) => {
  await page.clock.setFixedTime(new Date(practiceTime));
  await page.goto('/');
  await addWord(page, 'because');
  await addWord(page, 'friend');

  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'because' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Correct', exact: true })).toBeHidden();
  await revealAndMark(page, 'Correct');
  await expect(page.getByRole('heading', { name: 'friend' })).toBeVisible();

  await page.reload();
  await page.getByRole('button', { name: 'Resume session' }).click();
  await expect(page.getByRole('heading', { name: 'friend' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Show spelling' })).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('heading', { name: 'because' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Incorrect', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Finish session' }).click();

  await expect(page.getByRole('heading', { name: 'Last session' })).toBeHidden();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'because' })).toBeVisible();
  await revealAndMark(page, 'Incorrect');
  await expect(page.getByRole('heading', { name: 'friend' })).toBeVisible();
  await revealAndMark(page, 'Correct');
  await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();
  await page.getByRole('button', { name: 'Finish session' }).click();
  const lastSession = page.getByRole('region', { name: 'Last session' });
  await expect(lastSession.getByText('1 of 2 correct')).toBeVisible();

  await page.reload();
  await expect(lastSession.getByText('1 of 2 correct')).toBeVisible();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();
  await page.getByRole('button', { name: 'Finish session' }).click();

  await page.clock.setFixedTime(new Date('2026-11-25T12:01:00'));
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'because' })).toBeVisible();
  await revealAndMark(page, 'Correct');
  await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();
});

test('resumes both the prompt and reveal before any attempt is marked', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('textbox', { name: /Prompt sentence/ }).fill('Put it over there.');
  await addWord(page, 'there');
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'there' })).toBeVisible();

  await page.reload();
  await page.getByRole('button', { name: 'Resume session' }).click();
  await expect(page.getByText('Put it over there.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Correct', exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Undo' })).toBeHidden();
  await page.getByRole('button', { name: 'Show spelling' }).click();
  await expect(page.getByRole('button', { name: 'Correct', exact: true })).toBeVisible();

  await page.reload();
  await page.getByRole('button', { name: 'Resume session' }).click();
  await expect(page.getByRole('heading', { name: 'there' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Show spelling' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Incorrect', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Undo' })).toBeHidden();
  await page.getByRole('button', { name: 'Finish session' }).click();
  await expect(page.getByRole('heading', { name: 'Word list' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Last session' })).toBeHidden();
});

test('resumes a caught-up session with a word added since the last prompt', async ({ page }) => {
  await page.clock.setFixedTime(new Date(practiceTime));
  await page.goto('/');
  await addWord(page, 'because');
  await page.getByRole('button', { name: 'Start session' }).click();
  await revealAndMark(page, 'Correct');
  await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();

  await page.reload();
  await addWord(page, 'friend');
  await page.getByRole('button', { name: 'Resume session' }).click();
  await expect(page.getByRole('heading', { name: 'friend' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
});

test('requires a trimmed spelling and distinguishes capitalisation and accents', async ({ page }) => {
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
  await expect(page.getByRole('listitem')).toHaveText(['Café', 'café', 'Cafe']);
});

test('re-marking an undone review attempt uses the earlier FSRS state', async ({ page }) => {
  await page.clock.setFixedTime(new Date(practiceTime));
  await page.goto('/');
  await addWord(page, 'thought');
  await page.getByRole('button', { name: 'Start session' }).click();
  await revealAndMark(page, 'Correct');
  await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();
  await page.getByRole('button', { name: 'Finish session' }).click();
  await expect(page.getByRole('region', { name: 'Last session' }).getByText('1 of 1 correct')).toBeVisible();

  await page.clock.setFixedTime(new Date('2026-11-25T12:10:00'));
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'thought' })).toBeVisible();
  await revealAndMark(page, 'Incorrect');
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
