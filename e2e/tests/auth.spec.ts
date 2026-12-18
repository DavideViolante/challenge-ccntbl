import { expect, test } from '@playwright/test';
import { login, newLibrarian, newMember, PASSWORD, uid, waitForEmail, LIBRARIAN } from './helpers';

test.describe('sign up and log in', () => {
  test('a visitor signs up, lands on search, and can log out and back in', async ({ page }) => {
    const email = `signup-${uid()}@e2e.test`;
    await page.goto('/signup');
    await page.getByLabel('Name (optional)').fill('Ada');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign up' }).click();

    await expect(page.getByRole('search')).toBeVisible();
    await expect(page.getByText(email)).toBeVisible();
    await expect(page.getByLabel('Balance', { exact: true })).toHaveText('€0.00');

    await page.getByRole('button', { name: 'Log out' }).click();
    await expect(page).toHaveURL(/\/login$/);

    await login(page, email);
    await expect(page.getByRole('search')).toBeVisible();
  });

  test('validates the sign-up form and rejects a duplicate email', async ({ page, browser }) => {
    const member = await newMember(browser);
    await page.goto('/signup');
    await page.getByLabel('Email').fill('not-an-email');
    await page.getByLabel('Password').fill('short');
    await page.getByRole('button', { name: 'Sign up' }).click();
    await expect(page.getByText('Enter a valid email address')).toBeVisible();
    await expect(page.getByText('Password must have at least 8 characters')).toBeVisible();

    await page.getByLabel('Email').fill(member.email);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign up' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page).toHaveURL(/\/signup$/);
  });

  test('a wrong password shows an error and keeps the visitor on the login page', async ({ page, browser }) => {
    const member = await newMember(browser);
    await login(page, member.email, 'wrong-password');
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);
  });

  test('the librarian lands on the desk after logging in', async ({ page }) => {
    await login(page, LIBRARIAN.email, LIBRARIAN.password);
    await expect(page).toHaveURL(/\/librarian\/desk$/);
    await expect(page.getByRole('heading', { name: 'Desk' })).toBeVisible();
  });
});

test.describe('route protection', () => {
  test('a visitor is sent to the login page and returned to the page they wanted', async ({ page, browser }) => {
    const member = await newMember(browser);
    await page.goto('/wallet');
    await expect(page).toHaveURL(/\/login$/);
    await login(page, member.email);
    await expect(page).toHaveURL(/\/wallet$/);
  });

  test('signed-in users cannot open the login or signup pages', async ({ browser }) => {
    const { page } = await newMember(browser);
    await page.goto('/login');
    await expect(page).not.toHaveURL(/\/login$/);
    await page.goto('/signup');
    await expect(page).not.toHaveURL(/\/signup$/);
  });

  test('a member cannot reach the librarian pages and sees no librarian links', async ({ browser }) => {
    const { page } = await newMember(browser);
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Desk' })).toHaveCount(0);
    for (const path of ['/librarian/desk', '/librarian/books']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { name: /Desk|References/ })).toHaveCount(0);
    }
  });

  test('the librarian cannot reach the member pages', async ({ browser }) => {
    const { page } = await newLibrarian(browser);
    await page.goto('/wallet');
    await expect(page.getByRole('heading', { name: 'Wallet' })).toHaveCount(0);
    await page.goto('/loans');
    await expect(page.getByRole('heading', { name: 'My loans' })).toHaveCount(0);
  });

  test('the API itself refuses a member on librarian endpoints', async ({ browser }) => {
    const { context } = await newMember(browser);
    const res = await context.request.get('/api/librarian/loans');
    expect(res.status()).toBe(403);
  });
});

test('password reset: the emailed link sets a new password', async ({ page, browser }) => {
  const member = await newMember(browser);
  await page.goto('/forgot-password');
  await page.getByLabel('Email').fill(member.email);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByRole('status')).toContainText('reset link is on its way');

  const mail = await waitForEmail(member.email);
  const link = mail.text.match(/reset-password\?token=[\w-]+/)?.[0];
  expect(link, 'the email contains a reset link').toBeTruthy();

  await page.goto(`/${link}`);
  await page.getByLabel('New password').fill('a-brand-new-password');
  await page.getByRole('button', { name: 'Save password' }).click();
  await expect(page).toHaveURL(/\/login$/);

  await login(page, member.email, PASSWORD);
  await expect(page.getByRole('alert')).toBeVisible(); // the old password no longer works
  await login(page, member.email, 'a-brand-new-password');
  await expect(page.getByRole('search')).toBeVisible();
});

test('password reset does not reveal whether an email is registered', async ({ page }) => {
  await page.goto('/forgot-password');
  await page.getByLabel('Email').fill(`nobody-${uid()}@e2e.test`);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByRole('status')).toContainText('reset link is on its way');
});
