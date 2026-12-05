import { expect, test, type Page } from '@playwright/test';
import { addWord } from './word-list-actions';

test.use({ timezoneId: 'Europe/London' });

test('shows completed sessions newest first and counts only marked attempts', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-25T12:00:00Z'));
  await page.goto('/');
  const navigation = page.getByRole('navigation', { name: 'Main' });
  const progress = navigation.getByRole('button', { name: 'Progress' });
  const practice = navigation.getByRole('button', { name: 'Practice' });
  const history = page.getByRole('region', { name: 'Session history' });
  const sessions = history.getByRole('listitem');
  const finish = page.getByRole('button', { name: 'Finish session' });

  await progress.click();
  await expect(page.getByRole('heading', { name: 'Progress', exact: true })).toBeVisible();
  await expect(history.getByText('No completed sessions yet.')).toBeVisible();

  await navigation.getByRole('button', { name: 'Word list' }).click();
  await addWord(page, 'friend');
  await addWord(page, 'because');
  await addWord(page, 'through');
  await practice.click();
  await expect(page.getByRole('heading', { name: 'friend', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'because', exact: true })).toBeVisible();

  await progress.click();
  await expect(history.getByText('No completed sessions yet.')).toBeVisible();
  await practice.click();
  await expect(page.getByRole('heading', { name: 'because', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Incorrect', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'through', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('heading', { name: 'because', exact: true })).toBeVisible();
  await finish.click();
  await expect(page.getByRole('heading', { name: 'Word list' })).toBeVisible();
  await progress.click();

  await expect(sessions).toHaveCount(1);
  await expect(sessions.locator('time')).toHaveText('25 Nov 2026');
  await expect(sessions.getByText('1 of 1 correct')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Weekly review accuracy' })).toBeHidden();

  await page.clock.setFixedTime(new Date('2026-11-26T12:00:00Z'));
  await practice.click();
  await expect(page.getByRole('heading', { name: 'friend', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Incorrect', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'because', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'through', exact: true })).toBeVisible();
  await finish.click();
  await expect(sessions.locator('time')).toHaveText(['26 Nov 2026', '25 Nov 2026']);
  await expect(history.getByRole('heading', { name: 'Session history' })).toBeFocused();
  await expect(sessions.getByText(/\d of \d correct/)).toHaveText([
    '1 of 2 correct',
    '1 of 1 correct',
  ]);

  await practice.click();
  await expect(page.getByRole('heading', { name: 'through', exact: true })).toBeVisible();
  await finish.click();
  await expect(sessions).toHaveCount(2);
  await page.reload();
  await progress.click();
  await expect(sessions.locator('time')).toHaveText(['26 Nov 2026', '25 Nov 2026']);
});

test('finishing a resumed session without marks returns to its starting view', async ({ page }) => {
  await page.goto('/');
  await addWord(page, 'friend');
  const navigation = page.getByRole('navigation', { name: 'Main' });
  await navigation.getByRole('button', { name: 'Progress' }).click();
  await navigation.getByRole('button', { name: 'Practice' }).click();
  await expect(page.getByRole('heading', { name: 'friend', exact: true })).toBeVisible();

  await page.reload();
  await page.getByRole('button', { name: 'Resume session' }).click();
  await expect(page.getByRole('heading', { name: 'friend', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Finish session' }).click();

  await expect(page.getByRole('heading', { name: 'Progress', exact: true })).toBeVisible();
  await expect(
    page.getByRole('region', { name: 'Session history' }).getByText('No completed sessions yet.')
  ).toBeVisible();
});

async function markWord(page: Page, spelling: string, mark: 'Correct' | 'Incorrect') {
  await expect(page.getByRole('heading', { name: spelling, exact: true })).toBeVisible();
  await page.getByRole('button', { name: mark, exact: true }).click();
}

test('shows weekly review accuracy once review attempts span two local calendar weeks', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-06-19T12:00:00+01:00'));
  await page.goto('/');
  for (const spelling of ['because', 'friend', 'through', 'enough']) await addWord(page, spelling);

  const navigation = page.getByRole('navigation', { name: 'Main' });
  const practice = navigation.getByRole('button', { name: 'Practice' });
  const progress = navigation.getByRole('button', { name: 'Progress' });
  const finish = page.getByRole('button', { name: 'Finish session' });
  const history = page.getByRole('region', { name: 'Session history' });
  const weekly = page.getByRole('region', { name: 'Weekly review accuracy' });

  await practice.click();
  for (const spelling of ['because', 'friend', 'through'])
    await markWord(page, spelling, 'Correct');
  await expect(page.getByRole('heading', { name: 'enough', exact: true })).toBeVisible();
  await finish.click();
  await expect(page.getByRole('heading', { name: 'Word list' })).toBeVisible();

  await page.clock.setFixedTime(new Date('2026-06-28T23:55:00+01:00'));
  await practice.click();
  await markWord(page, 'because', 'Incorrect');
  await expect(page.getByRole('heading', { name: 'friend', exact: true })).toBeVisible();
  await progress.click();
  await expect(history.getByText('3 of 3 correct')).toBeVisible();
  await expect(weekly).toBeHidden();

  await page.clock.setFixedTime(new Date('2026-06-29T00:05:00+01:00'));
  await practice.click();
  await markWord(page, 'friend', 'Correct');
  await markWord(page, 'through', 'Incorrect');
  await markWord(page, 'enough', 'Correct');
  await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();
  await progress.click();

  const weeks = weekly.getByRole('listitem');
  await expect(weeks.locator('time')).toHaveText(['Week of 29 Jun 2026', 'Week of 22 Jun 2026']);
  await expect(weeks.nth(0).getByText('so far', { exact: true })).toBeVisible();
  await expect(weeks.nth(1).getByText('so far', { exact: true })).toBeHidden();
  await expect(weeks.getByText(/\d of \d correct/)).toHaveText([
    '1 of 2 correct',
    '0 of 1 correct',
  ]);
  await expect(weeks.getByText(/^\d+%$/)).toHaveText(['50%', '0%']);
  await expect(history.getByRole('listitem')).toHaveCount(1);

  await practice.click();
  await finish.click();
  await expect(page.getByRole('heading', { name: 'Word list' })).toBeVisible();
  await progress.click();
  await expect(history.getByRole('listitem').locator('time')).toHaveText([
    '28 Jun 2026',
    '19 Jun 2026',
  ]);
  await expect(history.getByText('2 of 4 correct')).toBeVisible();
  await expect(weeks.getByText(/\d of \d correct/)).toHaveText([
    '1 of 2 correct',
    '0 of 1 correct',
  ]);
});

test('preserves past results when spellings are corrected, removed and restored', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-11-23T12:00:00Z'));
  await page.goto('/');
  await addWord(page, 'café');
  await addWord(page, 'Cafe');

  const navigation = page.getByRole('navigation', { name: 'Main' });
  const practice = navigation.getByRole('button', { name: 'Practice' });
  const progress = navigation.getByRole('button', { name: 'Progress' });
  const wordList = navigation.getByRole('button', { name: 'Word list' });
  const finish = page.getByRole('button', { name: 'Finish session' });
  for (const [date, marks] of [
    [
      '2026-11-23T12:00:00Z',
      [
        ['café', 'Correct'],
        ['Cafe', 'Correct'],
      ],
    ],
    ['2026-11-24T12:00:00Z', [['café', 'Incorrect']]],
    [
      '2026-11-30T12:00:00Z',
      [
        ['Cafe', 'Incorrect'],
        ['café', 'Correct'],
      ],
    ],
  ] as const) {
    await page.clock.setFixedTime(new Date(date));
    await practice.click();
    for (const [spelling, mark] of marks) await markWord(page, spelling, mark);
    await finish.click();
    await expect(page.getByRole('heading', { name: 'Word list' })).toBeVisible();
  }

  const results = /\d+ of \d+ correct/;
  const sessionResults = page.getByRole('region', { name: 'Session history' }).getByText(results);
  const weekly = page.getByRole('region', { name: 'Weekly review accuracy' });
  const reviewResults = weekly.getByText(results);
  const pastSessions = ['1 of 2 correct', '0 of 1 correct', '2 of 2 correct'];
  const pastReviews = ['1 of 2 correct', '0 of 1 correct'];
  await progress.click();
  await expect(sessionResults).toHaveText(pastSessions);
  await expect(reviewResults).toHaveText(pastReviews);

  await wordList.click();
  await page.getByRole('button', { name: 'Edit café', exact: true }).click();
  await page.getByRole('textbox', { name: 'Spelling', exact: true }).fill('cafe');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('button', { name: 'Edit cafe', exact: true })).toBeVisible();
  const editOldWord = page.getByRole('button', { name: 'Edit Cafe', exact: true });
  await editOldWord.click();
  await page.getByRole('button', { name: 'Remove word', exact: true }).click();
  await expect(editOldWord).toBeHidden();
  await progress.click();
  await expect(sessionResults).toHaveText(pastSessions);
  await expect(reviewResults).toHaveText(pastReviews);

  await practice.click();
  await markWord(page, 'cafe', 'Incorrect');
  await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();
  await finish.click();
  await expect(sessionResults).toHaveText(['0 of 1 correct', ...pastSessions]);
  await expect(reviewResults).toHaveText(pastReviews);

  await page.clock.setFixedTime(new Date('2026-12-14T12:00:00Z'));
  await wordList.click();
  await addWord(page, 'café');
  await progress.click();
  await expect(reviewResults).toHaveText(pastReviews);
  await practice.click();
  await markWord(page, 'café', 'Correct');
  await expect(page.getByRole('heading', { name: 'cafe', exact: true })).toBeVisible();
  await finish.click();
  await expect(sessionResults).toHaveText(['1 of 1 correct', '0 of 1 correct', ...pastSessions]);
  await expect(reviewResults).toHaveText(['1 of 1 correct', ...pastReviews]);
  await expect(
    weekly.getByRole('listitem').nth(0).getByText('so far', { exact: true })
  ).toBeVisible();
});
