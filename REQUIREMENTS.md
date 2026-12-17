# Interview Case: Book Library Platform

**Tech:** Node.js (TypeScript), Express and MongoDB for the backend; React (TypeScript) for the front-end. You can add other tools (Redis, a queue, a UI library) if you explain why and everything starts with `docker compose up`.

The Royal Library of Belgium wants a platform where members find and borrow books online and librarians manage stock and the front desk. It holds **100M references**, has **50k members** and a small team of librarians. Build the backend and a web front-end.

**The spec is incomplete on purpose.** Write down every assumption you make in the README. You probably won't finish everything, so prioritise and tell us what you left out and why. AI tools are allowed; tell us how you used them.

## 1. Accounts and authentication
* Members sign up with email and password, log in, log out and reset a forgotten password by email.
* A session survives a page reload. Logout ends the session on the server.
* Librarians can't sign up themselves. Seed one librarian.
* A member can delete their account.

## 2. Catalogue
* Librarians add, edit and delete references.
* Members search by title, author and publication-year range.
* Your search has to work at 100M references.
* Seed from the file books_sample.csv. Running the seed twice must not create duplicates.

## 3. Copies, holds and loans
* A reference has 4 copies by default. A librarian can change that per reference.
* A member places a hold online. It keeps one copy for them for 48 hours. When the member collects it at the desk, a librarian confirms the pickup and a loan starts, due 21 days later. If nobody collects it within 48 hours, the hold expires.
* A member can have at most 3 holds and loans combined, and never two copies of the same reference.
* If no copy is free, the member can join a waitlist. When a copy comes back, the first eligible member on the list gets a 48-hour hold automatically.
* A librarian records returns.
* A member can see their own history. A librarian can see everyone's.

## 4. Wallet
* Members top up their wallet through a mock payment endpoint. The payment provider can call it more than once for the same payment.
* A hold costs €3, charged when it is placed. The member gets it back if they cancel before pickup, but not if the hold expires.
* Late fee: €0.20 for each calendar day the loan is late, counted in Belgian time (Europe/Brussels). A day that has started counts in full. Once the late fees reach the book's retail price, the member is treated as having bought the book: the loan closes, the copy leaves the stock and no more fees are charged.
* A hold can't make the balance go negative. Late fees can. A member with a negative balance can't place holds.
* Every change to a balance must be traceable to its cause.

## 5. Notifications
* Send an email 2 days before a due date, 7 days after it, when a hold is ready, and when a hold expires. Put Mailpit (a local mail catcher) in the compose file.
* Each email goes out once per event, even when the API runs on several instances or a job crashes halfway. Retry sends that fail.

## 6. Front-end (React + TypeScript)
* Sign-up, login and password-reset screens.
* Catalogue search that updates as you type, and a book page that shows availability and a "Hold" or "Join waitlist" button.
* "My loans" with due dates and late fees as they build up; a wallet page with the balance, the list of transactions and a top-up.
* For librarians: manage references, and a desk screen to confirm pickups and returns.
* We look at state handling and correctness, not at pixels.

## Deliverables
* A GitHub repo. docker compose up starts the API, Mongo, the front-end and Mailpit, and seeds the data.
* A README with how to run and test it, the API reference, your assumptions, your design decisions, and what you would do with more time.