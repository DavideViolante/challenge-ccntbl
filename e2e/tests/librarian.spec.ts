import { expect, test } from '@playwright/test';
import { createBook, newLibrarian, uid } from './helpers';

test.describe('librarian: references', () => {
  test('adds a book, which then shows up in the catalogue search', async ({ browser }) => {
    const { page } = await newLibrarian(browser);
    const token = uid();
    const title = `Zzadded ${token}`;

    await page.goto('/librarian/books');
    await page.getByRole('button', { name: 'Add book' }).click();
    await page.getByLabel('ISBN', { exact: true }).fill(`E2E-${token}`);
    await page.getByLabel('Title', { exact: true }).fill(title);
    await page.getByLabel('Author', { exact: true }).fill(`Zzwriter ${token}`);
    await page.getByLabel('Year', { exact: true }).fill('1999');
    await page.getByLabel('Retail price (€)').fill('15.50');
    await page.getByLabel('Copies', { exact: true }).fill('3');
    await page.getByRole('button', { name: 'Save' }).click();

    await page.getByLabel('Search by title').fill(title);
    const row = page.getByRole('listitem').filter({ hasText: title });
    await expect(row).toContainText('€15.50');
    await expect(row).toContainText('3/3 available');

    await page.goto('/');
    await page.getByLabel('Title', { exact: true }).fill(title);
    await expect(page.getByRole('link', { name: title })).toBeVisible();
  });

  test('numeric fields only accept digits (and a decimal point for the price)', async ({ browser }) => {
    const { page } = await newLibrarian(browser);
    await page.goto('/librarian/books');
    await page.getByRole('button', { name: 'Add book' }).click();
    await page.getByLabel('Year', { exact: true }).pressSequentially('19ab9x9');
    await expect(page.getByLabel('Year', { exact: true })).toHaveValue('1999');
    await page.getByLabel('Retail price (€)').fill('');
    await page.getByLabel('Retail price (€)').pressSequentially('1a2.345');
    await expect(page.getByLabel('Retail price (€)')).toHaveValue('12.34');
    await page.getByLabel('Copies', { exact: true }).fill('');
    await page.getByLabel('Copies', { exact: true }).pressSequentially('4e');
    await expect(page.getByLabel('Copies', { exact: true })).toHaveValue('4');
  });

  test('edits a book', async ({ browser }) => {
    const librarian = await newLibrarian(browser);
    const book = await createBook(librarian);
    const { page } = librarian;
    await page.goto('/librarian/books');
    await page.getByLabel('Search by title').fill(book.title);
    const row = page.getByRole('listitem').filter({ hasText: book.title });
    await row.getByRole('button', { name: 'Edit' }).click();
    await page.getByLabel('Copies', { exact: true }).fill('5');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(row).toContainText('5/5 available');
  });

  test('searches by title and by author', async ({ browser }) => {
    const librarian = await newLibrarian(browser);
    const book = await createBook(librarian);
    const { page } = librarian;
    await page.goto('/librarian/books');
    await page.getByLabel('Search by author').fill(book.author);
    await expect(page.getByRole('listitem').filter({ hasText: book.title })).toBeVisible();
    await page.getByLabel('Search by author').fill('');
    await page.getByLabel('Search by title').fill(book.title);
    await expect(page.getByRole('listitem').filter({ hasText: book.title })).toBeVisible();
  });

  test('deleting asks for confirmation; dismissing keeps the book, accepting removes it', async ({ browser }) => {
    const librarian = await newLibrarian(browser);
    const book = await createBook(librarian);
    const { page } = librarian;
    await page.goto('/librarian/books');
    await page.getByLabel('Search by title').fill(book.title);
    const row = page.getByRole('listitem').filter({ hasText: book.title });

    page.once('dialog', (d) => {
      expect(d.message()).toContain(book.title);
      void d.dismiss();
    });
    await row.getByRole('button', { name: 'Delete' }).click();
    await expect(row).toBeVisible();

    page.once('dialog', (d) => void d.accept());
    await row.getByRole('button', { name: 'Delete' }).click();
    await expect(row).toHaveCount(0);
  });
});
