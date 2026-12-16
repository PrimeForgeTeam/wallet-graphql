import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AccountTransaction, MonthlyStat } from './models.js';

/** Anything that can run raw SQL: the client itself or an interactive transaction. */
export type SqlRunner = Pick<PrismaService, '$queryRaw'>;

export interface AccountFunds {
  accountId: number;
  /** Completed incoming minus completed outgoing. */
  balance: string;
  /** Balance minus outgoing holds that are not settled yet. */
  available: string;
}

export interface StatementLine extends AccountTransaction {
  accountId: number;
}

export interface UserMonthlyStat extends MonthlyStat {
  userId: number;
}

export const ZERO_FUNDS = { balance: '0.00', available: '0.00' } as const;

/**
 * Read side of the ledger. Balances are derived from the transactions table,
 * never cached, so every replica sees the same numbers.
 *
 * Rules (see DECISIONS.md):
 * - balance counts COMPLETED transactions only;
 * - a HELD outgoing transaction without children is an open hold and lowers
 *   `available`; a child (COMPLETED capture or FAILED release) closes it;
 * - incoming holds are ignored until they complete.
 */
@Injectable()
export class LedgerRepository {
  constructor(private readonly prisma: PrismaService) {}

  async funds(
    accountIds: readonly number[],
    db: SqlRunner = this.prisma,
  ): Promise<AccountFunds[]> {
    if (accountIds.length === 0) return [];
    const ids = [...accountIds];
    return db.$queryRaw<AccountFunds[]>`
      WITH moves AS (
        SELECT t.account_to AS account_id,
               t.amount AS delta,
               t.status = 'COMPLETED' AS completed,
               FALSE AS open_hold
        FROM transactions t
        WHERE t.account_to = ANY(${ids}::int[])
        UNION ALL
        SELECT t.account_from,
               -t.amount,
               t.status = 'COMPLETED',
               t.status = 'HELD' AND NOT EXISTS (
                 SELECT 1 FROM transactions c WHERE c.parent_id = t.id
               )
        FROM transactions t
        WHERE t.account_from = ANY(${ids}::int[])
      ),
      totals AS (
        SELECT account_id,
               COALESCE(SUM(delta) FILTER (WHERE completed), 0) AS balance,
               COALESCE(SUM(-delta) FILTER (WHERE open_hold), 0) AS held
        FROM moves
        GROUP BY account_id
      )
      SELECT account_id AS "accountId",
             balance::numeric(20, 2)::text AS balance,
             (balance - held)::numeric(20, 2)::text AS available
      FROM totals`;
  }

  async statements(
    accountIds: readonly number[],
    limit: number,
  ): Promise<StatementLine[]> {
    if (accountIds.length === 0) return [];
    const ids = [...accountIds];
    return this.prisma.$queryRaw<StatementLine[]>`
      SELECT "accountId", id, amount, status, "createdAt"
      FROM (
        SELECT m.account_id AS "accountId",
               m.id,
               m.amount::text AS amount,
               m.status::text AS status,
               m.created_at AS "createdAt",
               ROW_NUMBER() OVER (
                 PARTITION BY m.account_id ORDER BY m.created_at DESC, m.id DESC
               ) AS rn
        FROM (
          SELECT account_to AS account_id, id, amount, status, created_at
          FROM transactions WHERE account_to = ANY(${ids}::int[])
          UNION ALL
          SELECT account_from, id, -amount, status, created_at
          FROM transactions WHERE account_from = ANY(${ids}::int[])
        ) m
      ) ranked
      WHERE rn <= ${limit}
      ORDER BY "accountId", rn`;
  }

  /**
   * Monthly cash flow per user and currency. Months are cut in UTC.
   * A refund or chargeback is a COMPLETED child of a COMPLETED parent going
   * the opposite way; the chain is walked to the original transaction, which
   * decides whether the reversal adjusts income or expense.
   */
  async monthlyStats(userIds: readonly number[]): Promise<UserMonthlyStat[]> {
    if (userIds.length === 0) return [];
    const ids = [...userIds];
    return this.prisma.$queryRaw<UserMonthlyStat[]>`
      WITH RECURSIVE
      own AS (
        SELECT id, user_id, currency FROM accounts WHERE user_id = ANY(${ids}::int[])
      ),
      legs AS (
        SELECT o.user_id, o.currency, t.id, t.amount, t.created_at,
               t.account_from, t.account_to, 'out' AS dir
        FROM transactions t
        JOIN own o ON o.id = t.account_from
        WHERE t.status = 'COMPLETED'
          AND NOT EXISTS (
            SELECT 1 FROM own x WHERE x.id = t.account_to AND x.user_id = o.user_id
          )
        UNION ALL
        SELECT o.user_id, o.currency, t.id, t.amount, t.created_at,
               t.account_from, t.account_to, 'in'
        FROM transactions t
        JOIN own o ON o.id = t.account_to
        WHERE t.status = 'COMPLETED'
          AND NOT EXISTS (
            SELECT 1 FROM own x WHERE x.id = t.account_from AND x.user_id = o.user_id
          )
      ),
      chain AS (
        SELECT l.user_id, l.id AS leg_id, t.parent_id, t.account_from, t.account_to, 0 AS depth
        FROM legs l
        JOIN transactions t ON t.id = l.id
        UNION ALL
        SELECT c.user_id, c.leg_id, p.parent_id, p.account_from, p.account_to, c.depth + 1
        FROM chain c
        JOIN transactions p ON p.id = c.parent_id
        WHERE p.status = 'COMPLETED'
          AND p.account_from IS NOT DISTINCT FROM c.account_to
          AND p.account_to IS NOT DISTINCT FROM c.account_from
          AND c.depth < 32
      ),
      reversal AS (
        SELECT user_id, leg_id, MAX(depth) % 2 = 1 AS odd
        FROM chain
        GROUP BY user_id, leg_id
      ),
      monthly AS (
        SELECT l.user_id,
               to_char(date_trunc('month', l.created_at AT TIME ZONE 'UTC'), 'YYYY-MM') AS month,
               l.currency,
               SUM(CASE
                     WHEN l.dir = 'in' AND NOT r.odd THEN l.amount
                     WHEN l.dir = 'out' AND r.odd THEN -l.amount
                     ELSE 0
                   END) AS income,
               SUM(CASE
                     WHEN l.dir = 'out' AND NOT r.odd THEN l.amount
                     WHEN l.dir = 'in' AND r.odd THEN -l.amount
                     ELSE 0
                   END) AS expense,
               COUNT(*) AS count
        FROM legs l
        JOIN reversal r ON r.user_id = l.user_id AND r.leg_id = l.id
        GROUP BY 1, 2, 3
      )
      SELECT user_id AS "userId",
             month,
             currency,
             income::numeric(20, 2)::text AS income,
             expense::numeric(20, 2)::text AS expense,
             count::int AS count
      FROM monthly
      ORDER BY user_id, month, currency`;
  }
}
