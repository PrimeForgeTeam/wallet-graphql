# Agent guide

Conventions of this repository. The reasons behind them are in
[`DECISIONS.md`](DECISIONS.md).

- TypeScript strict mode, no `any`. Code, comments and docs in English.
- Money is `DECIMAL(18, 2)` in PostgreSQL, `Prisma.Decimal` in TypeScript and
  the `Money` string scalar in GraphQL. Never a JS `number`.
- Balances are derived from `transactions` in SQL (`LedgerRepository`); there
  is no in-process cache or lock. Mutations go through `WalletService`, which
  row-locks the accounts in PostgreSQL.
- Nested GraphQL fields use the per-request DataLoaders in `wallet/loaders.ts`.
- Schema and data changes are new Prisma migrations; applied migrations are
  never edited. The generated client is not committed.
- `npm run lint` and `npm test` (against `make up background=yes`) must pass
  before a commit.
