-- Money: exact decimals instead of binary floating point.
-- Every seeded amount has at most two decimals, so rounding loses nothing.
ALTER TABLE "transactions"
  ALTER COLUMN "amount" TYPE DECIMAL(18, 2) USING round("amount"::numeric, 2);

ALTER TABLE "transactions"
  ADD CONSTRAINT "transactions_amount_positive" CHECK ("amount" > 0),
  ADD CONSTRAINT "transactions_has_account" CHECK ("account_from" IS NOT NULL OR "account_to" IS NOT NULL),
  ADD CONSTRAINT "transactions_distinct_accounts" CHECK ("account_from" IS DISTINCT FROM "account_to");

-- One clock for every replica: the database sets the timestamp.
ALTER TABLE "transactions" ALTER COLUMN "created_at" SET DEFAULT CURRENT_TIMESTAMP;

-- Safe client retries for mutations.
ALTER TABLE "transactions" ADD COLUMN "idempotency_key" TEXT;
CREATE UNIQUE INDEX "transactions_idempotency_key_key" ON "transactions"("idempotency_key");

-- Lookups used by the API.
CREATE UNIQUE INDEX "users_name_key" ON "users"("name");
CREATE INDEX "accounts_user_id_idx" ON "accounts"("user_id");
CREATE INDEX "transactions_account_from_created_at_idx" ON "transactions"("account_from", "created_at");
CREATE INDEX "transactions_account_to_created_at_idx" ON "transactions"("account_to", "created_at");
CREATE INDEX "transactions_parent_id_idx" ON "transactions"("parent_id");

-- The seed inserted explicit ids, so the SERIAL sequences still start at 1
-- and the first INSERT would fail with a duplicate primary key.
SELECT setval(pg_get_serial_sequence('"users"', 'id'), COALESCE((SELECT MAX("id") FROM "users"), 0) + 1, false);
SELECT setval(pg_get_serial_sequence('"accounts"', 'id'), COALESCE((SELECT MAX("id") FROM "accounts"), 0) + 1, false);
SELECT setval(pg_get_serial_sequence('"transactions"', 'id'), COALESCE((SELECT MAX("id") FROM "transactions"), 0) + 1, false);
