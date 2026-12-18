import { expect, test } from '@playwright/test';
import { createBook, newLibrarian, newMember, uid } from './helpers';

test.describe('search', () => {
  test('finds a book by a title prefix, and opens its page', async ({ browser }) => {
    const librarian = await newLibrarian(browser);
    const book = await createBook(librarian);
    const { page } = await newMember(browser);

    await page.goto('/');
    await page.getByLabel('Title', { exact: true }).fill(book.title.slice(0, 'Zzbook '.length + 5));
    await expect(page.getByRole('link', { name: book.title })).toBeVisible();

    await page.getByRole('link', { name: book.title }).click();
    await expect(page.getByRole('heading', { name: book.title })).toBeVisible();
    await expect(page.getByText(book.author)).toBeVisible();
    await expect(page.getByText('2 of 2 copies available')).toBeVisible();
  });

  test('finds a book by author, and narrows by year', async ({ browser }) => {
    const librarian = await newLibrarian(browser);
    const book = await createBook(librarian, { year: 1987 });
    const { page } = await newMember(browser);

    await page.goto('/');
    await page.getByLabel('Author').fill(book.author);
    await expect(page.getByRole('link', { name: book.title })).toBeVisible();

    await page.getByLabel('Year from').selectOption('1990');
    await expect(page.getByText('No books found.')).toBeVisible();

    await page.getByLabel('Year from').selectOption('1980');
    await page.getByLabel('Year to').selectOption('1989');
    await expect(page.getByRole('link', { name: book.title })).toBeVisible();
  });

  test('shows an empty state when nothing matches', async ({ browser }) => {
    const { page } = await newMember(browser);
    await page.goto('/');
    await page.getByLabel('Title', { exact: true }).fill(`nomatch${uid()}`);
    await expect(page.getByText('No books found.')).toBeVisible();
  });

  test('the year dropdowns do not allow a contradictory range', async ({ browser }) => {
    const { page } = await newMember(browser);
    await page.goto('/');
    await page.getByLabel('Year from').selectOption('1990');
    await expect(page.getByLabel('Year to').locator('option[value="1989"]')).toBeDisabled();
  });

  test('lists are paged with "Load more"', async ({ browser }) => {
    const { page } = await newMember(browser);
    await page.goto('/');
    const items = page.getByRole('list').getByRole('listitem');
    await expect(items.first()).toBeVisible();
    const before = await items.count();
    await page.getByRole('button', { name: 'Load more' }).click();
    await expect.poll(() => items.count()).toBeGreaterThan(before);
  });
});
