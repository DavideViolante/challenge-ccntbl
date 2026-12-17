# Implementation Plan

Book Library Platform: see [REQUIREMENTS.md](./REQUIREMENTS.md). Aligned with the target stack in the job description.

## 1. Stack

| Area | Choice |
|---|---|
| API | Node.js, TypeScript, Express, Zod (validation + API reference) |
| DB | MongoDB + Mongoose, single-node replica set (needed for transactions) |
| Queues / jobs | Redis + BullMQ |
| Events | Tiny in-process domain event bus; SNS/SQS mapping noted in README |
| Email | Nodemailer -> Mailpit |
| Backend tests | Jest (+ Supertest, real Mongo replica set) |
| Front-end | React 19, Vite, Tailwind, TanStack Query, React Router |
| Front-end tests | Vitest + Testing Library |
| Logging | pino with request IDs; Sentry/Datadog noted in README |
| Repo | Two apps (`api/`, `web/`), one `package.json` each, no monorepo tooling |
| Agents | Short `AGENTS.md` with project guidelines |

## 2. Repository layout

```
api/
  src/
    config/ shared/ (money, time, errors, event bus, logger)
    modules/
      auth/  catalogue/  inventory/  wallet/  notifications/
        domain/        pure TS rules, no Mongoose/Express imports
        repositories/  Mongoose models + queries
        services/      read and write services
        http/          routes + Zod schemas
    jobs/              BullMQ queues, workers, daily sweep
    seed/              librarian + CSV seed
  test/
web/
  src/ (api client, auth context, pages, components)
docker-compose.yml  AGENTS.md  PLAN.md  README.md
```

Domain folders are used only where there are real rules (late fees, eligibility, waitlist, state transitions). Auth and catalogue CRUD stay plain service + Mongoose.

## 3. Key design decisions

### Search at 100M
- Books store `titleTokens` and `authorTokens` (lowercase, accent-stripped words).
- Multikey indexes `{titleTokens, year}` and `{authorTokens, year}`; word-prefix via range query `{$gte: t, $lt: t + '\uffff'}`, extra terms as filters.
- Keyset pagination on `_id`, never `skip`.
- `{$gte: t, $lt: t + '\uffff'}` is a prefix match that can use a B-tree index. `\uffff` is a very high character, so the range covers every string starting with `t` (for `t = "har"`: "har", "harry", "harvest"...). Unlike an unanchored regex, Mongo walks only that slice of the index.
- Why never `skip`: `skip(n)` still reads and discards the first `n` index entries, so page 10,000 costs 10,000 pages of work and gets slower the deeper you go. Keyset pagination sends back the last `_id` seen and asks for `_id > lastId` with `limit`, so every page costs the same, however deep, and results stay stable when documents are inserted meanwhile.
- Unique index on ISBN.
- Proof: script generating 1M+ synthetic books and an `explain()` run.
- Trade-offs documented: index size, no relevance/typo tolerance. Upgrade path: Atlas Search / OpenSearch via change streams.

### Copies, holds, concurrency
- Counters on the book: `totalCopies`, `heldCopies`, `loanedCopies`, `lostCopies`.
- Hold placement = one Mongo transaction: conditional atomic update on the book (`held + loaned + lost < total`), member counter `activeCount < 3` (conditional `$inc`), insert hold, wallet charge.
- Partial unique index `{memberId, bookId}` on active holds/loans (no duplicate copy per member).
- Hold states: `active | collected | cancelled | expired`. Loan states: `active | returned | bought`.

### Waitlist
- Collection with FIFO position, unique `{memberId, bookId}`.
- `promote-waitlist` BullMQ job per book (one at a time per book) on any freed copy (return, cancel, expiry, stock increase).
- Walks the queue; first eligible member (under limit, balance >= EUR 3) gets a hold + charge. Ineligible members are skipped and keep their place.

### Wallet
- Append-only `ledger`: signed integer cents, `type`, `refType/refId`, unique `idempotencyKey`.
- Member `balance` is a cache, `$inc`ed in the same transaction as the ledger insert. A test checks balance == sum(ledger).
- Mock top-up is idempotent by `paymentId` (duplicate returns the original result).
- Hold charge is a conditional debit (`balance >= 300`); late fees are unconditional; negative balance blocks holds.
- Cancel before pickup refunds; expiry does not.

### Late fees and buy-out
- Computed on read: Brussels calendar days (luxon, `Europe/Brussels`), a started day counts fully. Due time stored in UTC.
- `fee = min(days * 20, price)`; at `fee >= price` the loan becomes `bought`, `totalCopies--`, no more fees.
- Daily sweep posts the fee delta to the ledger, key `late_fee:{loanId}:{date}`; return also settles.
- No price in the CSV: every book gets a default `priceCents` of 2000 (EUR 20) at seed time; librarians can edit it per book (optional on create/edit).

### Notifications
- `notifications` collection with unique key `(type, entityId)`; status `pending | sent | failed`.
- BullMQ email job: deterministic job ID, retries with backoff.
- Crash between send and marking `sent`: documented as at-least-once at the SMTP edge.
- Reminders (due -2d, due +7d) from one daily repeatable sweep; hold ready and hold expired from domain events.

### BullMQ usage
1. Delayed job `hold-expiry:{holdId}` (+48h), re-checks state before acting.
2. Email job with retries.
3. `promote-waitlist` job per book.
4. One daily repeatable sweep: reminders, late-fee deltas, expiry safety net.

### Domain events
- Bus: `HoldPlaced`, `HoldCancelled`, `HoldExpired`, `LoanStarted`, `LoanReturned`, `LoanBoughtOut`.
- Handlers only enqueue BullMQ jobs. Wallet is called directly inside the transaction (must be atomic).
- Known gap: crash between commit and enqueue; the daily sweep is the safety net. Production answer: transactional outbox + SNS/SQS (README).

### Auth
- Server-side sessions in Mongo, httpOnly SameSite cookie; logout deletes the session.
- argon2 password hashing; reset tokens random, stored hashed, single-use, short expiry; same response whether the email exists or not.
- `member` / `librarian` roles; seeded librarian; signup creates members only.
- Account deletion refused with active loans/holds; otherwise anonymise (keeps ledger and history consistent).

### Seeding
- `bulkWrite` upsert keyed on ISBN; a one-shot `seed` container in compose; also seeds the librarian. Idempotent (tested).

## 4. Build order (each step ends with passing tests and a commit)

1. **Scaffold**: `api`, `web`, compose (api, web, mongo replica set, redis, mailpit, seed), Jest, lint, `/health`, pino, config with Zod env parsing, `AGENTS.md`.
2. **Auth**: signup, login, logout, `/me`, reset flow, role middleware, seeded librarian, account deletion.
3. **Catalogue**: model + indexes, librarian CRUD, CSV seed, token-based search API with year range and keyset pagination, 1M-row explain script.
4. **Wallet**: ledger, idempotent top-up, balance and transactions endpoints.
5. **Holds / loans / waitlist**: place, cancel, confirm pickup, return, expiry, waitlist, copies-per-reference update, member and librarian history.
6. **Late fees**: pure function, ledger posting, buy-out rule.
7. **Jobs + notifications**: BullMQ queues and workers, event bus wiring, notification dedupe and retries, daily sweep.
8. **Front-end**: auth screens; debounced, abortable search; book page; my loans; wallet; librarian references and desk screen.
9. **README**: run/test, API reference, assumptions, design decisions, AI usage, left out and why, what I would do with more time. OpenSearch/Elasticsearch (search at scale) and SNS/SQS (events) are only cited here as the production path, not used in the project.

## 5. Tests

Backend (Jest):
- Last copy requested by N parallel requests -> exactly one hold.
- 3-item limit and duplicate-reference rule under concurrency.
- Duplicate top-up credits once; hold can't overdraw; negative balance blocks holds.
- Late days across midnight and DST in Brussels; buy-out cap; no fees after buy-out.
- Refund on cancel, none on expiry.
- Waitlist skips an ineligible member and keeps their place.
- Notification sent once with two workers; failed send retried.
- Seed idempotent; ledger sum == balance.

Front-end (Vitest + Testing Library):
- Search: typing is debounced (one request after the pause, not per keystroke), and a stale in-flight request is aborted so old results never overwrite newer ones.
- Book page: shows "Hold" when a copy is free, "Join waitlist" when none is, and disables or hides the button when the member already has the book or is at the 3-item limit.
- Hold success invalidates the loans, wallet and book queries (availability and balance refresh).
- Wallet: top-up updates the balance and transaction list; a negative balance shows the "holds blocked" message.
- My loans: due date and late fee render correctly, including the bought-out state.
- Auth guard: unauthenticated users are redirected to login; the librarian desk is hidden from members.
- Login, sign-up and reset forms: Zod validation errors and server error messages are displayed.

## 6. Assumptions to document (initial list)

Keep this list growing during implementation: every assumption or choice made along the way goes into the README.

- Default retail price of EUR 20 per book (the CSV has no price, and the price is only used by the buy-out rule); editable by librarians.
- Reducing `totalCopies` below held + loaned is rejected.
- Waitlist: ineligible members are skipped but keep their position.
- Waitlist promotion charges the EUR 3 at promotion time.
- Cancelling a hold frees the copy and triggers waitlist promotion.
- Account deletion = anonymise, blocked with active loans/holds.
- Returning a late loan settles the outstanding fee before closing.
- All timestamps UTC; late-day counting in Europe/Brussels.
- Emails are best-effort at-least-once at the SMTP edge, deduped at creation.
