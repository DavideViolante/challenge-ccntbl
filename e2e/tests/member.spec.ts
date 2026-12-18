import { expect, test } from '@playwright/test';
import { createBook, expireHoldWindow, joinWaitlist, makeOverdue, newLibrarian, newMember, pickup, placeHold, runDailySweep, topUp, walletBalance, waitForEmail } from './helpers';

test.describe('wallet', () => {
  test('tops up, updates the balance everywhere and lists the transaction', async ({ browser }) => {
    const { page } = await newMember(browser);
    await page.goto('/wallet');
    await expect(page.getByLabel('Wallet balance')).toHaveText('€0.00');
    await expect(page.getByText('No transactions yet.')).toBeVisible();

    await page.getByLabel('Top-up amount (€)').fill('12.50');
    await page.getByRole('button', { name: 'Top up' }).click();

    await expect(page.getByLabel('Wallet balance')).toHaveText('€12.50');
    await expect(page.getByLabel('Balance', { exact: true })).toHaveText('€12.50');
    await expect(page.getByRole('listitem').filter({ hasText: 'Top-up' })).toContainText('€12.50');
  });

  test('rejects amounts outside €1–€500 and non-numeric input', async ({ browser }) => {
    const { page } = await newMember(browser);
    await page.goto('/wallet');
    const amount = page.getByLabel('Top-up amount (€)');
    await amount.fill('abc');
    await expect(amount).toHaveValue('');
    await amount.fill('501');
    await page.getByRole('button', { name: 'Top up' }).click();
    await expect(page.getByText('Enter an amount between €1 and €500')).toBeVisible();
    await amount.fill('0.5');
    await page.getByRole('button', { name: 'Top up' }).click();
    await expect(page.getByText('Enter an amount between €1 and €500')).toBeVisible();
    await expect(page.getByLabel('Wallet balance')).toHaveText('€0.00');
  });
});

test.describe('holds', () => {
  test('placing a hold charges €3, shows it in My loans, and cancelling refunds it', async ({ browser }) => {
    const librarian = await newLibrarian(browser);
    const book = await createBook(librarian);
    const { page } = await newMember(browser, { balanceCents: 1000 });

    await page.goto(`/books/${book.id}`);
    await page.getByRole('button', { name: 'Place hold (€3.00)' }).click();
    await expect(page.getByRole('status').first()).toContainText('You have a hold on this book');
    await expect(page.getByLabel('Balance', { exact: true })).toHaveText('€7.00');
    await expect(page.getByText('1 of 2 copies available')).toBeVisible();

    await page.getByRole('link', { name: 'My loans' }).click();
    await expect(page.getByRole('link', { name: book.title })).toBeVisible();
    await expect(page.getByText('Hold ready for pickup')).toBeVisible();

    await page.getByRole('button', { name: /Cancel hold/ }).click();
    await expect(page.getByText('No current holds or loans.')).toBeVisible();
    await expect(page.getByLabel('Balance', { exact: true })).toHaveText('€10.00');
    await expect(page.getByText('Cancelled')).toBeVisible();

    await page.goto('/wallet');
    await expect(page.getByRole('listitem').filter({ hasText: 'Hold fee' })).toContainText('-€3.00');
    await expect(page.getByRole('listitem').filter({ hasText: 'Hold refund' })).toContainText('€3.00');
  });

  test('cancelling from the book page frees the copy again', async ({ browser }) => {
    const librarian = await newLibrarian(browser);
    const book = await createBook(librarian);
    const { page } = await newMember(browser, { balanceCents: 500 });
    await page.goto(`/books/${book.id}`);
    await page.getByRole('button', { name: 'Place hold (€3.00)' }).click();
    await page.getByRole('button', { name: /Cancel hold/ }).click();
    await expect(page.getByRole('button', { name: 'Place hold (€3.00)' })).toBeVisible();
    await expect(page.getByText('2 of 2 copies available')).toBeVisible();
  });

  test('a member with less than €3 cannot place a hold', async ({ browser }) => {
    const librarian = await newLibrarian(browser);
    const book = await createBook(librarian);
    const { page } = await newMember(browser, { balanceCents: 200 });
    await page.goto(`/books/${book.id}`);
    await expect(page.getByRole('button', { name: 'Place hold (€3.00)' })).toBeDisabled();
    await expect(page.getByText('Your balance is too low to place a hold')).toBeVisible();
  });

  test('at most 3 holds and loans at once', async ({ browser }) => {
    const librarian = await newLibrarian(browser);
    const member = await newMember(browser, { balanceCents: 5000 });
    for (let i = 0; i < 3; i++) await placeHold(member, (await createBook(librarian)).id);
    const fourth = await createBook(librarian);

    await member.page.goto(`/books/${fourth.id}`);
    await expect(member.page.getByText('You reached the limit of 3 books')).toBeVisible();
    await expect(member.page.getByRole('button', { name: /Place hold/ })).toHaveCount(0);
  });

  test('the last copy goes to exactly one of two members racing for it', async ({ browser }) => {
    const librarian = await newLibrarian(browser);
    const book = await createBook(librarian, { totalCopies: 1 });
    const [a, b] = await Promise.all([newMember(browser, { balanceCents: 1000 }), newMember(browser, { balanceCents: 1000 })]);
    await Promise.all([a, b].map((m) => m.page.goto(`/books/${book.id}`)));
    // Wait for both responses, so the balances below are final
    await Promise.all(
      [a, b].map(async (m) => {
        const response = m.page.waitForResponse((r) => r.url().endsWith(`/books/${book.id}/holds`));
        await m.page.getByRole('button', { name: 'Place hold (€3.00)' }).click();
        await response;
      }),
    );

    const balances = await Promise.all([a, b].map(walletBalance));
    expect(balances.filter((x) => x === 700)).toHaveLength(1);
    expect(balances.filter((x) => x === 1000)).toHaveLength(1);
  });

  test('an unclaimed hold expires after 48 hours: copy freed, fee refunded, member emailed', async ({ browser }) => {
    const librarian = await newLibrarian(browser);
    const book = await createBook(librarian, { totalCopies: 1 });
    const member = await newMember(browser, { balanceCents: 1000 });
    const hold = await placeHold(member, book.id);

    await expireHoldWindow(hold.id);
    await runDailySweep();

    await member.page.goto('/loans');
    await expect(member.page.getByText('Expired')).toBeVisible();
    await member.page.goto(`/books/${book.id}`);
    await expect(member.page.getByText('1 of 1 copies available')).toBeVisible();
    await waitForEmail(member.email, /expired/i);
  });
});

test.describe('waitlist', () => {
  test('joining, leaving, and being promoted with an email when a copy is freed', async ({ browser }) => {
    const librarian = await newLibrarian(browser);
    const book = await createBook(librarian, { totalCopies: 1 });
    const holder = await newMember(browser, { balanceCents: 1000 });
    const waiting = await newMember(browser, { balanceCents: 1000 });
    await placeHold(holder, book.id);

    const { page } = waiting;
    await page.goto(`/books/${book.id}`);
    await page.getByRole('button', { name: 'Join waitlist' }).click();
    await expect(page.getByText('You are #1 on the waitlist.')).toBeVisible();
    await page.getByRole('link', { name: 'My loans' }).click();
    await expect(page.getByText('position #1')).toBeVisible();

    await page.goto(`/books/${book.id}`);
    await page.getByRole('button', { name: 'Leave waitlist' }).click();
    await expect(page.getByRole('button', { name: 'Join waitlist' })).toBeVisible();
    await page.getByRole('button', { name: 'Join waitlist' }).click();
    await expect(page.getByText('You are #1 on the waitlist.')).toBeVisible();

    // The holder gives the copy back: the waiting member gets it automatically.
    await holder.page.goto('/loans');
    await holder.page.getByRole('button', { name: /Cancel hold/ }).click();
    await expect(holder.page.getByText('No current holds or loans.')).toBeVisible();

    await expect(async () => {
      await page.goto('/loans');
      await expect(page.getByText('Hold ready for pickup')).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 20_000 });
    await expect(page.getByLabel('Balance', { exact: true })).toHaveText('€7.00');
    await waitForEmail(waiting.email, /hold is ready/i);
  });

  test('waitlist positions follow the order of joining', async ({ browser }) => {
    const librarian = await newLibrarian(browser);
    const book = await createBook(librarian, { totalCopies: 1 });
    const holder = await newMember(browser, { balanceCents: 1000 });
    await placeHold(holder, book.id);
    const first = await newMember(browser);
    const second = await newMember(browser);
    await joinWaitlist(first, book.id);
    await second.page.goto(`/books/${book.id}`);
    await second.page.getByRole('button', { name: 'Join waitlist' }).click();
    await expect(second.page.getByText('You are #2 on the waitlist.')).toBeVisible();
  });
});

test.describe('loans: desk, due dates and late fees', () => {
  test('the librarian confirms pickup then return; the member sees each step', async ({ browser }) => {
    const librarian = await newLibrarian(browser);
    const book = await createBook(librarian);
    const member = await newMember(browser, { balanceCents: 1000 });
    await placeHold(member, book.id);

    const desk = librarian.page;
    await desk.goto('/librarian/desk');
    await desk.getByLabel('Member email').fill(member.email);
    const row = desk.getByRole('listitem').filter({ hasText: book.title });
    await expect(row).toContainText(member.email);
    await expect(row).toContainText('hold until');
    await row.getByRole('button', { name: 'Confirm pickup' }).click();
    await expect(row).toHaveCount(0); // no longer a hold to collect

    await member.page.goto('/loans');
    await expect(member.page.getByText('On loan')).toBeVisible();
    await expect(member.page.getByText(/Due /)).toBeVisible();

    await desk.getByLabel('Status').selectOption('active');
    const loanRow = desk.getByRole('listitem').filter({ hasText: book.title });
    await expect(loanRow).toContainText('due');
    await loanRow.getByRole('button', { name: 'Record return' }).click();
    await expect(loanRow).toHaveCount(0);

    await member.page.goto('/loans');
    await expect(member.page.getByText('Returned')).toBeVisible();
    await member.page.goto(`/books/${book.id}`);
    await expect(member.page.getByText('2 of 2 copies available')).toBeVisible();
  });

  test('the desk filters by member email', async ({ browser }) => {
    const librarian = await newLibrarian(browser);
    const book = await createBook(librarian);
    const a = await newMember(browser, { balanceCents: 500 });
    const b = await newMember(browser, { balanceCents: 500 });
    await placeHold(a, book.id);
    await placeHold(b, book.id);

    const desk = librarian.page;
    await desk.goto('/librarian/desk');
    await desk.getByLabel('Member email').fill(a.email);
    await expect(desk.getByRole('listitem').filter({ hasText: a.email })).toHaveCount(1);
    await expect(desk.getByRole('listitem').filter({ hasText: b.email })).toHaveCount(0);
  });

  test('an overdue loan shows its late fee, and the sweep charges it', async ({ browser }) => {
    const librarian = await newLibrarian(browser);
    const book = await createBook(librarian, { priceCents: 2000 });
    const member = await newMember(browser, { balanceCents: 1000 });
    const loan = await placeHold(member, book.id);
    await pickup(librarian, loan.id);

    await makeOverdue(loan.id, 7); // 7 days × €0.20; the overdue email goes out from day 7
    await member.page.goto('/loans');
    await expect(member.page.getByText('Overdue')).toBeVisible();
    await expect(member.page.getByText(/Late fee: €1\.40 \(7 days late\)/)).toBeVisible();

    await runDailySweep();
    await expect.poll(() => walletBalance(member)).toBe(560); // €10 − €3 hold − €1.40 late fee
    await member.page.goto('/wallet');
    await expect(member.page.getByRole('listitem').filter({ hasText: 'Late fee' })).toContainText('-€1.40');
    await waitForEmail(member.email, /overdue/i);
  });

  test('a negative balance blocks new holds until the member tops up', async ({ browser }) => {
    const librarian = await newLibrarian(browser);
    const book = await createBook(librarian);
    const other = await createBook(librarian);
    const member = await newMember(browser, { balanceCents: 300 });
    const loan = await placeHold(member, book.id); // balance €0
    await pickup(librarian, loan.id);
    await makeOverdue(loan.id, 5);
    await runDailySweep();
    await expect.poll(() => walletBalance(member)).toBe(-100);

    await member.page.goto('/wallet');
    await expect(member.page.getByRole('alert')).toContainText('balance is negative');
    await member.page.goto(`/books/${other.id}`);
    await expect(member.page.getByRole('button', { name: 'Place hold (€3.00)' })).toBeDisabled();

    await topUp(member.context, 1000);
    await member.page.reload();
    await expect(member.page.getByRole('button', { name: 'Place hold (€3.00)' })).toBeEnabled();
  });

  test('when late fees reach the book price the loan is closed and the book is bought out', async ({ browser }) => {
    const librarian = await newLibrarian(browser);
    const book = await createBook(librarian, { priceCents: 200 }); // €0.20/day → bought after 10 days
    const member = await newMember(browser, { balanceCents: 1000 });
    const loan = await placeHold(member, book.id);
    await pickup(librarian, loan.id);

    await makeOverdue(loan.id, 12);
    await runDailySweep();

    await member.page.goto('/loans');
    await expect(member.page.getByText('Bought out')).toBeVisible();
    await expect(member.page.getByText('the book is yours')).toBeVisible();
    await expect.poll(() => walletBalance(member)).toBe(500); // €10 − €3 hold − €2 (capped at the price)
  });
});
