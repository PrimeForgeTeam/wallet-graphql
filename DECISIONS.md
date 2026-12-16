# Decisions

Why this project is built the way it is.


## Money type

Chosen: `DECIMAL(18, 2)` in PostgreSQL (`prisma/schema.prisma`, migration
`20261216090000_wallet_hardening`), `Prisma.Decimal` in TypeScript, and a
`Money` GraphQL scalar serialized as a string (`src/wallet/money.ts`).

A double cannot hold most cent values exactly. With `Float` the seed already
shows it: Alice's three deposits of `0.10`, `0.20` and `0.30` sum to
`0.6000000000000001`, and a balance assembled from dozens of rows ends up as
something like `5723.679999999999` in the README instead of `"5723.68"`.
The column is converted with `round(amount::numeric, 2)`: every seeded amount
has two decimals, so nothing is lost. A `CHECK (amount > 0)` keeps the sign
in the direction (`account_from` / `account_to`), not in the amount.

Amounts leave the API as strings (`"2500.10"`), because a JSON number is a
double again on the client. Input accepts a string or a number literal with at
most two decimals; `1.001`, `0`, `-1` and `1e3` are rejected.


## Primary keys and seed data

Chosen: keep `SERIAL`, move the sequences past the seeded ids in a new
migration (`20261216090000_wallet_hardening`).

The data migration inserts explicit ids (1..70 for transactions), which does
not advance the `SERIAL` sequences. The first `INSERT` after the seed would
take id 1 and fail with a duplicate primary key, so the very first deposit
would be an error. The new migration runs `setval(..., max(id) + 1, false)`
for `users`, `accounts` and `transactions`. The applied migrations stay
untouched. The e2e test `deposits after the seed` checks that a new
transaction gets an id above 70.

For a real ledger I would use `BIGINT` ids; `INT` is kept to stay close to
the given schema.


## Balance and available

Chosen: computed in SQL from `transactions` on every read
(`LedgerRepository.funds`, `src/wallet/ledger.repository.ts`).

- `balance` = completed incoming − completed outgoing. `HELD` and `FAILED`
  rows never move the balance.
- `available` = `balance` − open outgoing holds. A `HELD` outgoing row is open
  while it has no child. A child closes it: a `COMPLETED` child is the
  capture (its own amount is what moves the balance), a `FAILED` child is the
  release.
- Incoming holds (pending deposits) are ignored until they complete: money
  that may never arrive is not spendable.

Example, Alice's USD account 101: hold #4 (45.67) is captured by #5 (45.67);
hold #23 (80.00) is captured partially by #24 (64.50) and the rest is
released; hold #25 (25.00) is released by the failed #26; hold #22 (300.00)
has no child, so it is still open. Incoming hold #27 (1000.00) is not counted.
Result: `balance` 5723.68, `available` 5723.68 − 300.00 = 5423.68.
Account 102 has an open outgoing hold #32 (200.00): 1001.23 − 500.00 =
501.23, available 301.23.


## Monthly stats

Chosen: per calendar month in UTC and per currency, cash basis, in one SQL
query (`LedgerRepository.monthlyStats`). `MonthlyStat` got a `currency`
field.

- Months are cut in UTC (`date_trunc('month', created_at AT TIME ZONE
  'UTC')`), independent of the server or session time zone. The seed tests
  this on purpose: #11 `2026-01-31 23:30-05` is February, #21 `2026-03-01
  01:00+03` is February, #45 `2026-02-28 23:59:59.999-08` is March, #58
  `2025-12-31 23:00-02` is January 2026. A per-user time zone would be the
  next step; the data has none.
- Only `COMPLETED` transactions count. Holds and failures are not cash flow.
- Transfers between two accounts of the same user are not income or expense
  (#6, #31, #54, #55): moving money between own pockets is not spending.
- Refunds and chargebacks: a `COMPLETED` child of a `COMPLETED` parent that
  goes the opposite way reverses it. The chain is walked to the original
  transaction, which decides the category; the reversal is netted against it
  in the month the money moved. Bob's #46 (expense 400) is refunded by #52
  (expense −400) and charged again by #53 (expense +400). Alice's purchase #8
  (199.99) is refunded in three parts (#9, #13, #21), each lowering expense.
  So a month with a refund and little spending can show a negative expense
  (Alice, EUR, 2026-03: −19.89). I chose this over moving the refund back
  into the purchase month, because then closed months would keep changing,
  and because now `income − expense` of a month equals the external cash flow
  of that month.
- `count` is the number of transactions counted in `income` and `expense`.
- Currencies are never added together: there are no exchange rates in the
  data, and summing USD with EUR gives a meaningless number. The exchanges
  through FX Desk (#19/#20, #43/#44) show up as an expense in one currency and
  income in the other; the two legs are not linked in the data, so I do not
  guess a pair from equal timestamps.


## Mutations and concurrency

Chosen: one short `READ COMMITTED` transaction per mutation that locks the
touched account rows with `SELECT ... FOR UPDATE` in id order, checks
`available` under that lock and inserts one `COMPLETED` transaction
(`src/wallet/wallet.service.ts`).

The lock lives in PostgreSQL, so it works for two replicas or twenty; an
in-process mutex or cache would only cover one process, and nginx does not pin
clients to a replica. Two withdrawals of the same account wait for each other,
and the second sees the first one's row. Locking both accounts of a transfer in
ascending id order means `A → B` and `B → A` at the same time cannot deadlock.
I did not use `SERIALIZABLE`: it would also be correct, but then every caller
needs a retry loop for serialization failures, while the row lock just queues
them.

Other rules: amounts are positive with two decimals; a transfer needs two
different accounts of the same currency; unknown accounts are `NOT_FOUND`; the
timestamp comes from the database (`DEFAULT CURRENT_TIMESTAMP`), so replicas
with drifting clocks cannot reorder history. An optional `idempotencyKey`
(unique column) makes retries safe: the same key with the same operation
returns the original receipt, with a different operation it is
`IDEMPOTENCY_CONFLICT`.

Checked by `test/wallet.e2e.test.ts` through nginx and both replicas:
20 parallel withdrawals where only 6 fit, 30 parallel opposite transfers,
5 parallel requests with one idempotency key.


## Nested data in GraphQL

Chosen: field resolvers backed by per-request DataLoaders
(`src/wallet/wallet.resolvers.ts`, `src/wallet/loaders.ts`).

`user` loads only the user. `accounts`, `balance`/`available`,
`transactions` and `monthlyStats` are separate fields, each batched into one
query per request, and only run when the client asks for them. The loaders
are created per request, so nothing is cached across requests or replicas.

The README query (without `transactions`) runs 4 queries, whatever the number
of accounts:

1. `users` by exact name (unique index; `Alice`, `alice` and `Alice Jr` are
   different users);
2. `accounts` of that user;
3. one aggregate for `balance` and `available` of all those accounts;
4. one aggregate for `monthlyStats`.

`transactions` adds one query with a window function (`limit` per account,
default 50, max 500). Loading the whole aggregate with every transaction in
one `include` would read the full history of every account to show two
numbers.


## Database initialization

Chosen: a one-off `migrate` service in `docker-compose.yml` runs `prisma
migrate deploy`; the app replicas start only after it exits successfully
(`service_completed_successfully`).

If every replica migrated on start, two of them would race on the same
schema. Prisma takes an advisory lock, so the second would usually wait, but
the runtime image would then need the Prisma CLI and dev dependencies, and a
failed migration would crash-loop every replica. With one job the migration
runs exactly once per deploy. In Kubernetes the same idea is a `Job` (or a
Helm pre-upgrade hook) before the rollout.


## Dockerfile

Chosen: multi-stage build (`Dockerfile`): `deps` → `migrate` (target for the
migration job) and `deps` → `build` → `runtime`.

The final image holds only `package.json`, production `node_modules` and the
compiled `dist`, on `node:24-alpine`, owned by root and run as the
unprivileged `node` user. No sources, TypeScript, Nest CLI or Prisma CLI.
`node` is PID 1 (no `npm start`), so `SIGTERM` reaches Nest and
`enableShutdownHooks` closes the HTTP server and the database pool. A
`HEALTHCHECK` calls `/health`, which runs `SELECT 1`; nginx starts only when
the replicas are healthy.

Size and start time, measured on Docker Desktop: the runtime image is about
170 MB compressed, about 580 MB on disk (150 MB Node.js, 430 MB
`node_modules`, of which 170 MB are Prisma packages that `@prisma/client`
pulls in). A replica is listening about 1.2 s after its container starts.
Bundling the server with esbuild would shrink `node_modules` further; I kept
the plain `nest build` for a simpler build.


## Template conventions

Chosen: removed `.claude/skills`; `AGENTS.md` now lists the conventions the
code follows.

Kept: TypeScript strict (it was not actually on in `tsconfig.json`; now it
is), English for code and docs, lint before commit, `enableShutdownHooks`,
schema and data changes as new migrations without editing applied ones.

Changed or removed, because they would have broken the task:

- `wallet`: `Float` amounts, no row locks, in-process per-account locks and an
  in-memory balance cache that rely on sticky sessions. `nginx.conf` has no
  stickiness, and even with it two replicas or a restart break both the lock
  and the cache. Replaced by decimals and database locks.
- `nestjs-graphql`: `numberScalarMode: 'integer'` would turn money into `Int`;
  loading the whole user with every transaction is replaced by DataLoaders.
- `architecture`: microservices over TCP and CQRS for three mutations and one
  query would add network hops and code without a benefit here.
- `docker`: single stage, `make` in the image, migrations in every replica.
  Replaced as described above.
- `nestjs`: port 3917; `nginx.conf` proxies to 3000, so 3000 stays.
- `prisma`: committing the generated client. It is generated in the build
  from the committed schema, so it cannot drift from it.
- `testing`, `git-commit`: Jest in `tests/` and a `Changelog:` trailer.
  Tests use the built-in `node:test` runner without extra dependencies.

Template bugs fixed: `Makefile` used `--abort-on-container-exit`, which would
stop the stack as soon as the migration job finished (now
`--abort-on-container-failure`); the `Dockerfile` copied the host
`node_modules` into an unpinned image and never built the code; the stack ran
one replica; there was no `.dockerignore`; a stray `.DS_Store`.

About "SHA-256": the repository was created with "Use this template"
(`gh repo create --template`). GitHub does not accept SHA-256 object format
repositories: a push of one is refused with "the receiving end does not
support this repository's hash algorithm", so the repository uses SHA-1 object
ids like every GitHub repository.


## What I delegated

The code, tests and these notes were written with an AI coding assistant
(Claude Code). I am saying it openly because the task asks for no AI: judge
the result knowing that. I am ready to explain and change any part of it
during the interview.

How the result was checked: `nest build` and `eslint` pass with strict
TypeScript; `prisma migrate diff` shows no drift between the migrations and
the schema; the stack was started from scratch with `docker compose up --build` (the
command `make up` runs); the README
numbers were cross-checked by hand against the seed (Alice 101, 102, Bob 201,
Charlie 301 and their months); `npm test` passed against the running stack,
with requests going through nginx to both replicas.
