# Tech Challenge - Royal Library: Book Library Platform

-> Read how this project was created [here](#human-notes).

Members search the catalogue, place holds (€3, 48h), collect books at the desk, pay late fees from a wallet and get email reminders. Librarians manage the references and run the desk (pickup and returns). Backend: Node.js, TypeScript, Express, MongoDB. Front-end: React, TypeScript.

## TL;DR

- **What it is:** a library app (tech challenge interview). Members search books, reserve them (€3), and pay late fees from a wallet. Librarians hand out and take back books.
- **Try it:** run `docker compose up --build`, then open http://localhost:5173. Log in as librarian with `librarian@library.local` / `librarian123`. Members sign up from the UI (then top up the wallet to place holds). Sent emails show up at http://localhost:8025. Put `books_sample.csv` in the repo root first.
- **Built with:** Node.js, Express and MongoDB for the backend, React for the front-end. Added Redis (BullMQ job queue) for emails and expiry jobs, and Mailpit to view emails. See [REQUIREMENTS.md](REQUIREMENTS.md)
- **The tricky parts:**
  - Two people reserving the last copy at once: only one wins, the database guarantees it.
  - Money: stored in cents, and every change is written in a ledger, so nobody is charged twice.
  - Search: fast even with 1 million books.
  - Late fees: counted per day in Belgian time, charged once per day.
  - Emails: each one is sent once, and retried if sending fails.
- **Tests:** `cd api && npm test`, `cd web && npm test`, plus browser tests in `e2e`. See [What proves what](#what-proves-what).
- **Read next:** [Key design decisions](#key-design-decisions) and [Assumptions](#assumptions-and-choices).
- **Not done:** email verification, real payments, a CI pipeline, and a fairness gap in the waitlist ([details](#known-gap-waitlist-fairness-example)).

## Demo image
![demo.png](demo.png)

## Run it

```bash
docker compose up --build
```

This starts MongoDB (single-node replica set, needed for transactions), Redis, Mailpit, a one-shot seed job, the API and the front-end.

| What | URL |
| --- | --- |
| Front-end | http://localhost:5173 |
| API (also proxied at `/api` by the front-end) | http://localhost:3000 |
| Mailpit (all emails) | http://localhost:8025 |

- Librarian account (seeded): `librarian@library.local` / `librarian123`. Members sign up from the UI.
- The seed loads `books_sample.csv` from the **repo root** at runtime (the file is git-ignored in this repo, so it is mounted read-only into the seed container instead of baked into the image). It is idempotent: re-running keeps librarian edits. If the file is missing, the seed warns and starts with an empty catalogue.

## Tests

Infrastructure for the backend tests: `docker compose up -d mongo redis mailpit`.

```bash
cd api && npm install && npm test      # Jest: 81 tests (concurrency, ledger, late fees, jobs, ...)
cd web && npm install && npm test      # Vitest + Testing Library: 31 tests
cd api && npm run bench:search -- 1000000   # synthetic search benchmark, prints explain() stats
cd api && npm run bench:search:csv -- 10000 100000 1000000   # realistic benchmark based on books_sample.csv
```

### End-to-end tests (Playwright)

They drive the real app in Chromium against the running stack. Use the e2e overlay: it points the stack at a separate database (`library_e2e`, seeded on startup) so the development data is never touched, and raises the abuse limits (every test signs up its own users from one IP):

```bash
docker compose -f docker-compose.yml -f docker-compose.e2e.yml up -d --build
cd e2e && npm install && npx playwright install chromium && npm test   # Playwright: 36 tests
```

Each test creates its own members and books (unique titles), so tests run in parallel and can be repeated on the same data. A global teardown deletes the members and books the suite created. Time-based rules (48 h hold expiry, overdue fees, buy-out) are covered by moving the loan's dates in Mongo and running the daily sweep on demand through its queue, instead of waiting.

### What proves what

| Requirement | Where it is tested |
| --- | --- |
| Sessions survive reload, logout ends them server-side; no self-chosen role | `auth.test.ts`; e2e `auth.spec.ts` |
| Password reset (single use, no account enumeration) | `auth.test.ts`; e2e `auth.spec.ts` (link read from Mailpit) |
| Account deletion | `auth.test.ts` |
| Search by title, author, year range; index only, keyset pages | `catalogue.test.ts`; e2e `search.spec.ts`; benchmarks |
| Seed is idempotent | `catalogue.test.ts` (books seed) |
| Last copy goes to one of many concurrent holds; max 3; no duplicate book | `inventory.test.ts`; e2e `member.spec.ts` |
| Hold: €3 charge, refund on cancel, none on expiry; 48 h expiry | `inventory.test.ts`; e2e `member.spec.ts` |
| Pickup (due +21 days), returns, history | `inventory.test.ts`; e2e `member.spec.ts` (desk) |
| Waitlist: FIFO promotion, no over-allocation | `inventory.test.ts`; e2e `member.spec.ts` |
| Mock payment is idempotent, even concurrently | `wallet.test.ts` |
| Ledger: no overdraft by holds, every change traceable, duplicate keys rejected | `wallet.test.ts` |
| Late fee in Brussels days (DST), buy-out, negative balance blocks holds | `lateFees.test.ts`; e2e `member.spec.ts` |
| Each email once, retried on failure, sent after crashes | `jobs.test.ts`; e2e (Mailpit) |
| Role protection, brute-force lockout, rate limits, Origin check | `auth.test.ts`, `health.test.ts`; e2e route protection |
| Front-end state: forms, guards, holds, wallet, desk | `web/src/test`; e2e |

## Architecture

Modular monolith (`api/src/modules`): `auth`, `catalogue`, `wallet`, `inventory` (holds, loans, waitlist, late fees), `notifications`. Each module has `http` (routes + Zod validation), `services`, `repositories` (Mongoose) and, where there are real rules, a pure `domain` folder (no Mongoose, no Express: late-fee maths, hold eligibility, waitlist selection, money constants). These are unit-testable without a database.

```
React (Vite, TanStack Query)  ->  nginx /api  ->  Express API  ->  MongoDB (transactions)
                                                      |  domain events (in-process)
                                                      v
                                          BullMQ on Redis  ->  workers ->  Mailpit
```

### Key design decisions

Each one is a trade-off: what I chose, why, and what it costs.

**Correctness under concurrency.** Every state change that spans several documents runs in a MongoDB transaction (`runInTransaction`, which also retries transient write conflicts and publishes domain events only after commit). A hold does, atomically: take a copy with a conditional update (`held + loaned < total`), claim one of the member's 3 slots *and* debit the €3 in a single conditional `$inc` on the user (`balance >= 300`, `activeCount < 3`), insert the hold, and write the ledger entry. A partial unique index on `{memberId, bookId}` (open holds and loans only) prevents a duplicate reference. Tests fire parallel requests for the last copy, for the 3-item limit and for the same book twice.

**Money is an append-only ledger.** Integer cents only. `postEntry` is the only way to change a balance: it applies the conditional `$inc` and inserts a ledger entry with `balanceAfterCents` in the same transaction. Every entry has a unique `idempotencyKey` (`hold_charge:{loanId}`, `late_fee:{loanId}:{date}`, top-up `paymentId`...), so retries and duplicate jobs cannot double-charge. The user's balance is a cache of the ledger sum (tested).

**Search at scale without regex or `skip`.** Titles and authors are tokenised at write time (`titleTokens`, `authorTokens`). Each typed word is a prefix range `{$gte: t, $lt: t + '\uffff'}` inside `$elemMatch` on a multikey index `{tokens, year}`, so every query is an index range scan (no COLLSCAN, verified with `explain` by the benchmark script). Pagination is keyset on `_id`, never `skip`. Trade-off: prefix matching only, no relevance ranking or typo tolerance, and a larger index. At real scale the production path would be OpenSearch/Elasticsearch fed from MongoDB; it was not used here to keep the stack small.

**Late fees are computed, then settled.** The fee is a pure function of the due date and "now" (Brussels calendar days via luxon, so DST days and local midnight are right), shown live on "My loans". A daily job posts only the new delta to the ledger (idempotent key per loan and day); returning a late loan settles first. Once the fee reaches the retail price the loan closes as `bought`, the copy leaves the stock (`totalCopies--`) and no more fees accrue.

**Background work and "once per event".** BullMQ on Redis runs: the delayed hold-expiry job (re-checks state, so a collected hold is untouched), the per-book waitlist promotion, email sending (retries with exponential backoff) and one daily repeatable sweep. Emails: a `notifications` row with a unique `(type, entityId)` key is created first; only the creator enqueues the job (deterministic job id), so multiple API instances, retries and crashes cannot produce duplicates. Delivery is at-least-once at the SMTP edge (a crash between sending and marking `sent` could resend); this is documented rather than hidden. The daily sweep also repairs lost events (missed expiry, missing notification, unpromoted waitlist).

**Events.** A tiny in-process event bus decouples modules (`hold.placed`, `hold.expired`, `book.copies_increased`, `member.deleted`...). Handlers only enqueue idempotent jobs. Known gap: a crash between commit and enqueue loses the event, which the daily sweep repairs. In production I would use a transactional outbox plus SNS/SQS (not used here to keep the project self-contained).

**Auth.** Server-side sessions in MongoDB (random token in an httpOnly, SameSite=Lax cookie; only its sha256 is stored; TTL index), argon2 password hashes, single-use hashed reset tokens (1h), the same response whether or not an email exists, `member` / `librarian` roles. SameSite=Lax is the CSRF protection; the API and front-end share an origin through the `/api` proxy. Rate limiting (Redis counters, fail-open): 30 auth requests per IP per 15 min, and an account is locked for 15 min after 5 failed logins (a lockout can be abused to annoy a user; a real system would add CAPTCHA or per-device tracking). Security headers come from `helmet` on the API and from nginx (CSP, nosniff, frame denial, referrer policy) on the front-end. Request bodies are capped at 10 kB and each client IP gets 600 requests per minute across the API (`/health` is exempt). State-changing requests whose `Origin` header does not match the request's host are rejected (CSRF defence in depth on top of SameSite).

**Front-end.** Vite, React 19, Tailwind, TanStack Query, React Router. Search is debounced (300 ms) and stale requests are aborted via the query `signal`. Mutations invalidate the affected queries (book, loans, wallet, balance, waitlist). Forms validate with Zod and show server errors.

## API reference (summary)

Errors are `{ "error": { "code", "message", "details?" } }`. Lists use keyset pagination: `?limit=&cursor=` returning `{ items, nextCursor }`.

| Method and path | Who | Notes |
| --- | --- | --- |
| `POST /auth/signup`, `/auth/login`, `/auth/logout`, `GET /auth/me`, `DELETE /auth/me` | all | account deletion needs the password |
| `POST /auth/password-reset/request`, `/auth/password-reset/confirm` | public | link goes to Mailpit |
| `GET /books?title=&author=&yearFrom=&yearTo=` | any user | prefix search, `availableCopies` included |
| `GET /books/years` | any user | oldest and newest year for the search filters; `Cache-Control: private, max-age=86400` |
| `GET /books/:id` | any user | |
| `POST /books`, `PATCH /books/:id`, `DELETE /books/:id` | librarian | copies, price, ISBN... |
| `POST /books/:id/holds` | member | 201; 409 `no_copies_available` / `limit_reached` / `already_reserved`; 402 `insufficient_funds` |
| `POST /books/:id/waitlist`, `DELETE /books/:id/waitlist`, `GET /waitlist` | member | only when no copy is free |
| `GET /loans?status=` | member | own holds, loans and history, with live late fees |
| `POST /loans/:id/cancel` | member | refunds €3 if the hold is still valid |
| `GET /librarian/loans?memberEmail=&status=` | librarian | everyone's history |
| `POST /librarian/loans/:id/pickup`, `/librarian/loans/:id/return` | librarian | |
| `GET /wallet`, `GET /wallet/transactions`, `POST /wallet/top-ups` | member | top-up is idempotent by `paymentId` (201 first time, 200 on replay, 409 if the same id is reused with different data) |
| `GET /health` | public | |

## Assumptions and choices

- **Price:** the CSV has no price, so every book gets a default retail price of €20 (editable by librarians). It is only used by the buy-out rule.
- **Copies:** every book is seeded with 4 copies; librarians can change it per reference. Lowering `totalCopies` below held + loaned copies is rejected. A buy-out removes the copy from the stock.
- **Late days:** the whole due day is on time; each Brussels calendar day that has started after it counts in full (€0.20). The due time is stored in UTC.
- **Returning a late loan** settles the outstanding fee first; if it reaches the price it is a buy-out instead of a return.
- **Holds:** the €3 fee is charged when the hold is placed. Cancelling a valid hold refunds it and frees the copy; an expired hold is not refunded. A hold that is past 48h but not yet processed by the job cannot be collected or cancelled for a refund.
- **Waitlist:** FIFO; joining is only allowed when no copy is free. When a copy frees up, the first *eligible* member (under the 3-item limit, balance of at least €3) gets a hold and pays the €3 at that moment. Ineligible members are skipped but keep their place. A member who places a hold directly leaves the waitlist. Deleted members are removed from waitlists.
- **Negative balance:** only late fees can cause it; it blocks new holds. Top-ups are limited to €1 to €500 (mock payment, no real provider).
- **Account deletion:** blocked with active holds/loans or a negative balance; otherwise the account is anonymised (the ledger and history stay consistent) and any positive balance is forfeited.
- **Reminders:** "2 days before" means within the last 2 Brussels calendar days before the due day; "7 days after" means once 7 days late (sent once per loan even if the sweep was down for a few days). The sweep runs daily at 02:00 Brussels time.
- **Search:** word-prefix matching on title and author, optional year range; no relevance ranking or typo tolerance.
- **Seed:** the CSV rows have a leading index column that the header does not list, so the seed reads the last five fields (ISBN, title, author, year, publisher).
- **Librarian credentials** are seeded with defaults (overridable with `LIBRARIAN_EMAIL` / `LIBRARIAN_PASSWORD`); signup only creates members.
- **Time:** all timestamps are stored in UTC and displayed in Brussels time.

## Left out, and what I would do with more time

- Email verification and signup abuse protection: accounts are active immediately, so a bot can create many accounts (30 signups per IP per 15 min), squat someone else's address, and, with the free mock top-up, tie up copies with holds. Fix: a single-use verification token (reusing the password-reset machinery) required before holds and top-ups, a stricter signup-only limit, a CAPTCHA and a disposable-email blocklist.
- CSRF tokens in addition to SameSite and the Origin check; per-user rate limits on the rest of the API.
- A transactional outbox (instead of in-process events + sweep repair), with SNS/SQS between services if the monolith is split.
- OpenSearch/Elasticsearch for relevance, typo tolerance and facets once the catalogue outgrows prefix search.
- A real payment provider and webhooks instead of the mock top-up; refunds of forfeited balances on account deletion.
- Email templates (HTML, i18n), per-member notification preferences, and queue/metrics dashboards (Bull Board, Prometheus).
- Waitlist fairness while a promotion job is still pending (see the example below).
- A CI pipeline (running the unit and Playwright suites) and linting config.
- Autocomplete while typing.
- Responsive design, mobile UI/UX.

### Known gap: waitlist fairness example

Book "Dune" has 1 copy, held by Alice. Bob is first on the waitlist, Carol is not on it.

1. Alice cancels her hold. In the same transaction the copy becomes free, and after commit the event `book.copies_increased` enqueues a promotion job for Dune.
2. In the (usually milliseconds) window before that job runs, Carol opens the book page and sees `availableCopies = 1`. She places a direct hold, which succeeds because a free copy exists.
3. The promotion job runs: no copy is left, so Bob stays first in the queue and keeps his place. He is not charged or skipped, but he lost the copy to someone who joined later.

Money and stock stay consistent (there is never an oversold copy or a double charge); only the strict FIFO ordering is not guaranteed in that window. Fix with more time: while a book has waiting members, reserve a free copy for the head of the queue (e.g. count it as `promotionPending` in the availability check so direct holds are rejected with 409), and have the daily sweep release the reservation if the member turns out to be ineligible.

## Search benchmark

Full results, method and analysis: [docs/BENCHMARK.md](docs/BENCHMARK.md). In short: every query is an index scan with keyset pagination, and selective queries stay at a few ms up to 10M books (up to 1M on the realistic CSV-based data). A medium-frequency word is the worst case, as its cost grows linearly with the collection. 100M was not measured (it needs more RAM than a laptop has) and would call for OpenSearch/Elasticsearch.

## How AI was used

I used an AI assistant (GitHub Copilot) as a pair programmer: first to challenge the requirements and agree a written plan (`PLAN.md`), then to implement it step by step with tests and one atomic conventional commit per step. I made the product and design decisions (stack choices, Mongo-native search, in-process events, default price, what to cite only in the README), reviewed the output, and ran the stack. `AGENTS.md` holds the project guidelines the assistant followed.

---

## Human notes
Approach used to complete this tech challenge:

1. Prepare the repo with the [REQUIREMENTS.md](REQUIREMENTS.md) and the CSV provided (gitignored)
2. Start brainstorming with AI to decide how to proceed with the plan. Iterated on the plan several times until me and AI agreed on the final plan and until we were confident enough and had no more doubts on key design decisions
3. Write the plan to a [PLAN.md](PLAN.md) file just for documentation purposes of this challenge
4. Start the implementation by AI, keeping commits tidy, conventional and atomic. In this way I can read each commit separately and sequentially and understand how AI proceeded to build the project.
5. From the final response after the implementation and from what AI wrote on this file (see "Left out" paragraph), I started iterating again with AI, one item for each iteration
   * 5a. AI made some assumptions, I read them to check if I agree too
   * 5b. I ask AI about some stuff I don't know or don't understand (eg: \uffff)
   * 5c. AI didn't test on a real browser -> I run the project to see the result and make some UI/UX adjustments -> I also ask AI to navigate the app by themself and check if everything work as planned (it found 1 real bug)
   * 5d. AI left out rate limiting -> it's ok for a test demo, should be added on a real scenario
   * 5e. I asked AI to create benchmark tests to understand the real performance on huge dataset, see [docs/BENCHMARK.md](docs/BENCHMARK.md)
   * 5f. Asked some security questions such as can a member access librarians page and confirmed auth middlewares exist -> Asked to add some more security measurements such as rate limits

