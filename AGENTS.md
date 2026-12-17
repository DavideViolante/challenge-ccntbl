# AGENTS.md

Guidelines for AI agents working on this repo. Keep it short; see [PLAN.md](./PLAN.md) for the full design.

## Layout
- `api/`: Node.js + TypeScript + Express + Zod + Mongoose + BullMQ. Modules in `api/src/modules/<name>/{domain,repositories,services,http}`.
- `web/`: React 19 + Vite + Tailwind + TanStack Query.
- `docker-compose.yml`: mongo (replica set), redis, mailpit, seed, api, web.

## Commands
- Infra for local dev/tests: `docker compose up -d mongo redis mailpit`
- API: `cd api && npm run dev | npm test | npm run typecheck`
- Web: `cd web && npm run dev | npm test`

## Rules
- Money is integer cents. Never use floats for amounts.
- Every balance change goes through the wallet ledger (idempotency key required); never `$inc` a balance directly.
- Late-fee days are counted in `Europe/Brussels`; timestamps are stored in UTC.
- `modules/*/domain` is pure TypeScript: no Mongoose, Express or I/O imports.
- Validate every request body/query with Zod. Errors use `AppError` (`api/src/shared/errors.ts`).
- Multi-document invariants (holds, loans, wallet) run in a Mongo transaction.
- Event handlers only enqueue BullMQ jobs; jobs must be idempotent.
- Changing a business rule requires a test. Prefer concurrency and edge-case tests over coverage.
- Use `127.0.0.1`, not `localhost`, for local service URLs (IPv6 resolution issues with docker ports).
- Conventional commits, small and atomic. Record any new assumption in the README "Assumptions" section.
