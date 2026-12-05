import { expect, type Page } from '@playwright/test';

export async function addWord(page: Page, spelling: string, sentence = '') {
  await page.getByRole('textbox', { name: 'Spelling', exact: true }).fill(spelling);
  await page.getByRole('textbox', { name: /Prompt sentence/ }).fill(sentence);
  await page.getByRole('button', { name: 'Add word' }).click();
  await expect(
    page.getByRole('list', { name: 'Spellings' }).getByText(spelling.trim(), { exact: true })
  ).toBeVisible();
}
