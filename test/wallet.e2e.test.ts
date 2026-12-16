/**
 * End-to-end tests against the running stack (nginx -> two app replicas ->
 * PostgreSQL). Start it with `make up background=yes`, then `npm test`.
 * The tests only touch accounts of users that the README query does not show
 * (Alice Jr 1001, Charlotte 501), and read balances before asserting, so they
 * can be repeated on the same database.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

const API = process.env.API_URL ?? 'http://localhost:3000/graphql';
const JR = 1001; // Alice Jr, USD
const CHARLOTTE = 501; // Charlotte, USD
const STORE_EUR = 802; // Corner Store, EUR

interface GqlError {
  message: string;
  extensions?: { code?: string };
}
interface GqlResponse<T> {
  data?: T;
  errors?: GqlError[];
}

async function gql<T>(query: string, variables: Record<string, unknown> = {}): Promise<GqlResponse<T>> {
  const res = await fetch(API, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  return (await res.json()) as GqlResponse<T>;
}

function cents(amount: string): bigint {
  const [whole, frac = ''] = amount.replace('-', '').split('.');
  const value = BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0'));
  return amount.startsWith('-') ? -value : value;
}

function money(value: bigint): string {
  const sign = value < 0n ? '-' : '';
  const abs = value < 0n ? -value : value;
  return `${sign}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
}

const KEY = () => `test-${randomUUID()}`;

const RECEIPT = 'id amount status createdAt from { id balance available } to { id balance available }';
const DEPOSIT = `mutation($id: Int!, $amount: Money!, $key: String) {
  deposit(accountId: $id, amount: $amount, idempotencyKey: $key) { ${RECEIPT} } }`;
const WITHDRAW = `mutation($id: Int!, $amount: Money!, $key: String) {
  withdraw(accountId: $id, amount: $amount, idempotencyKey: $key) { ${RECEIPT} } }`;
const TRANSFER = `mutation($from: Int!, $to: Int!, $amount: Money!, $key: String) {
  transfer(fromAccountId: $from, toAccountId: $to, amount: $amount, idempotencyKey: $key) { ${RECEIPT} } }`;

interface Funds {
  balance: string;
  available: string;
}
interface Receipt {
  id: number;
  amount: string;
  status: string;
  from: ({ id: number } & Funds) | null;
  to: ({ id: number } & Funds) | null;
}

async function funds(userName: string, accountId: number): Promise<Funds> {
  const r = await gql<{ user: { accounts: ({ id: number } & Funds)[] } }>(
    `query($name: String!) { user(name: $name) { accounts { id balance available } } }`,
    { name: userName },
  );
  assert.equal(r.errors, undefined);
  const account = r.data!.user.accounts.find((a) => a.id === accountId);
  assert.ok(account, `account ${accountId} of ${userName}`);
  return account;
}

function code(r: GqlResponse<unknown>): string | undefined {
  return r.errors?.[0]?.extensions?.code;
}

describe('wallet API', () => {
  it('deposits after the seed (sequences are past the seeded ids)', async () => {
    const r = await gql<{ deposit: Receipt }>(DEPOSIT, { id: JR, amount: '100.00', key: KEY() });
    assert.equal(r.errors, undefined);
    assert.ok(r.data!.deposit.id > 70);
    assert.equal(r.data!.deposit.amount, '100.00');
    assert.equal(r.data!.deposit.status, 'COMPLETED');
  });

  it('never overdraws under parallel withdrawals across replicas', async () => {
    const before = cents((await funds('Alice Jr', JR)).available);
    const step = before / 7n + 1n; // at most 6 of them fit
    const attempts = 20;
    const results = await Promise.all(
      Array.from({ length: attempts }, () =>
        gql<{ withdraw: Receipt }>(WITHDRAW, { id: JR, amount: money(step), key: KEY() }),
      ),
    );
    const ok = results.filter((r) => !r.errors).length;
    const rejected = results.filter((r) => code(r) === 'INSUFFICIENT_FUNDS').length;
    assert.equal(ok + rejected, attempts, JSON.stringify(results.find((r) => r.errors && code(r) !== 'INSUFFICIENT_FUNDS')));
    assert.equal(BigInt(ok), before / step);
    const after = await funds('Alice Jr', JR);
    assert.equal(cents(after.available), before - BigInt(ok) * step);
    assert.ok(cents(after.balance) >= 0n);
  });

  it('runs opposite transfers in parallel without deadlocks', async () => {
    await gql(DEPOSIT, { id: JR, amount: '50.00', key: KEY() });
    await gql(DEPOSIT, { id: CHARLOTTE, amount: '50.00', key: KEY() });
    const jr = cents((await funds('Alice Jr', JR)).balance);
    const ch = cents((await funds('Charlotte', CHARLOTTE)).balance);
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        gql<{ transfer: Receipt }>(TRANSFER, {
          from: i % 2 ? JR : CHARLOTTE,
          to: i % 2 ? CHARLOTTE : JR,
          amount: '1.00',
          key: KEY(),
        }),
      ),
    );
    assert.deepEqual(results.filter((r) => r.errors), []);
    assert.equal(cents((await funds('Alice Jr', JR)).balance), jr);
    assert.equal(cents((await funds('Charlotte', CHARLOTTE)).balance), ch);
  });

  it('applies an idempotency key once, even for parallel retries', async () => {
    const key = KEY();
    const before = cents((await funds('Charlotte', CHARLOTTE)).balance);
    const results = await Promise.all(
      Array.from({ length: 5 }, () => gql<{ deposit: Receipt }>(DEPOSIT, { id: CHARLOTTE, amount: '7.77', key })),
    );
    assert.deepEqual(results.filter((r) => r.errors), []);
    assert.equal(new Set(results.map((r) => r.data!.deposit.id)).size, 1);
    assert.equal(cents((await funds('Charlotte', CHARLOTTE)).balance), before + 777n);

    const conflict = await gql(DEPOSIT, { id: CHARLOTTE, amount: '7.78', key });
    assert.equal(code(conflict), 'IDEMPOTENCY_CONFLICT');
  });

  it('rejects bad amounts', async () => {
    for (const amount of ['0', '0.00', '-1', '1.001', 'abc', '1e3', '100000000000000']) {
      const r = await gql(DEPOSIT, { id: JR, amount });
      assert.equal(code(r), 'BAD_USER_INPUT', amount);
    }
    const literal = await gql(`mutation { deposit(accountId: ${JR}, amount: 0.1) { id } }`);
    assert.equal(literal.errors, undefined, 'a decimal literal with <= 2 digits is fine');
  });

  it('rejects unknown accounts, self transfers, currency mismatch and overdraft', async () => {
    assert.equal(code(await gql(DEPOSIT, { id: 999999, amount: '1.00' })), 'NOT_FOUND');
    assert.equal(code(await gql(TRANSFER, { from: JR, to: JR, amount: '1.00' })), 'BAD_USER_INPUT');
    assert.equal(code(await gql(TRANSFER, { from: JR, to: STORE_EUR, amount: '1.00' })), 'CURRENCY_MISMATCH');
    assert.equal(code(await gql(WITHDRAW, { id: CHARLOTTE, amount: '99999999.00' })), 'INSUFFICIENT_FUNDS');
  });

  it('matches user names exactly', async () => {
    const q = `query($name: String!) { user(name: $name) { name accounts { id } } }`;
    const lower = await gql<{ user: { name: string; accounts: { id: number }[] } | null }>(q, { name: 'alice' });
    assert.equal(lower.data!.user!.name, 'alice');
    assert.deepEqual(lower.data!.user!.accounts, [{ id: 401 }]);
    const prefix = await gql<{ user: null }>(q, { name: 'Ali' });
    assert.equal(prefix.data!.user, null);
  });

  it('returns a statement with signed amounts, newest first', async () => {
    const r = await gql<{
      user: { accounts: { id: number; transactions: { amount: string; status: string; createdAt: string }[] }[] };
    }>(`{ user(name: "Alice") { accounts { id transactions(limit: 3) { amount status createdAt } } } }`);
    assert.equal(r.errors, undefined);
    const usd = r.data!.user.accounts.find((a) => a.id === 101)!;
    assert.equal(usd.transactions.length, 3);
    assert.deepEqual(usd.transactions[0], { amount: '-9.97', status: 'COMPLETED', createdAt: '2026-12-01T08:00:00.000Z' });
    const times = usd.transactions.map((t) => t.createdAt);
    assert.deepEqual([...times].sort().reverse(), times);
  });
});
