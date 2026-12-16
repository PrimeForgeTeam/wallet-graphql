import { Injectable, Logger } from '@nestjs/common';
import { Prisma, TransactionStatus } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { badInput, walletError } from './errors.js';
import { LedgerRepository, ZERO_FUNDS } from './ledger.repository.js';
import { Account, TransactionReceipt } from './models.js';
import { Money } from './money.js';

interface Operation {
  kind: 'deposit' | 'withdrawal' | 'transfer';
  from: number | null;
  to: number | null;
  amount: Money;
  idempotencyKey: string | null;
}

interface StoredTransaction {
  id: number;
  accountFromId: number | null;
  accountToId: number | null;
  amount: Prisma.Decimal;
  status: TransactionStatus;
  createdAt: Date;
}

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_.:-]{8,64}$/;

/**
 * Write side of the wallet. Every mutation runs in one short database
 * transaction that row-locks the touched accounts (in id order, so opposite
 * transfers cannot deadlock), checks available funds under that lock and
 * inserts one COMPLETED transaction. The lock lives in PostgreSQL, so it
 * holds across any number of replicas.
 */
@Injectable()
export class WalletService {
  private readonly logger = new Logger(WalletService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerRepository,
  ) {}

  deposit(
    accountId: number,
    amount: Money,
    key?: string | null,
  ): Promise<TransactionReceipt> {
    return this.execute({
      kind: 'deposit',
      from: null,
      to: accountId,
      amount,
      idempotencyKey: this.checkKey(key),
    });
  }

  withdraw(
    accountId: number,
    amount: Money,
    key?: string | null,
  ): Promise<TransactionReceipt> {
    return this.execute({
      kind: 'withdrawal',
      from: accountId,
      to: null,
      amount,
      idempotencyKey: this.checkKey(key),
    });
  }

  transfer(
    fromAccountId: number,
    toAccountId: number,
    amount: Money,
    key?: string | null,
  ): Promise<TransactionReceipt> {
    if (fromAccountId === toAccountId) {
      throw badInput('Cannot transfer to the same account');
    }
    return this.execute({
      kind: 'transfer',
      from: fromAccountId,
      to: toAccountId,
      amount,
      idempotencyKey: this.checkKey(key),
    });
  }

  private checkKey(key?: string | null): string | null {
    if (key == null) return null;
    if (!IDEMPOTENCY_KEY.test(key)) {
      throw badInput(
        'idempotencyKey must be 8-64 characters: letters, digits, "_", ".", ":" or "-"',
      );
    }
    return key;
  }

  private async execute(op: Operation): Promise<TransactionReceipt> {
    const ids = [op.from, op.to].filter((id): id is number => id !== null);
    for (const id of ids) {
      if (!Number.isSafeInteger(id) || id <= 0)
        throw badInput('Account id must be positive');
    }

    let accounts: Map<number, Account>;
    let stored: StoredTransaction;
    try {
      [accounts, stored] = await this.prisma.$transaction(
        async (tx) => {
          const locked = await tx.$queryRaw<Account[]>`
            SELECT id, currency FROM accounts
            WHERE id = ANY(${[...ids].sort((a, b) => a - b)}::int[])
            ORDER BY id
            FOR UPDATE`;
          const byId = new Map(locked.map((a) => [a.id, a]));
          const missing = ids.find((id) => !byId.has(id));
          if (missing !== undefined) {
            throw walletError('NOT_FOUND', `Account ${missing} not found`);
          }
          if (op.from !== null && op.to !== null) {
            const from = byId.get(op.from)!.currency;
            const to = byId.get(op.to)!.currency;
            if (from !== to) {
              throw walletError(
                'CURRENCY_MISMATCH',
                `Cannot transfer ${from} to a ${to} account: no exchange rates in this wallet`,
              );
            }
          }

          if (op.idempotencyKey !== null) {
            const previous = await tx.transaction.findUnique({
              where: { idempotencyKey: op.idempotencyKey },
            });
            if (previous) return [byId, this.replay(previous, op)] as const;
          }

          if (op.from !== null) {
            const [funds = ZERO_FUNDS] = await this.ledger.funds([op.from], tx);
            if (new Prisma.Decimal(funds.available).lt(op.amount)) {
              throw walletError(
                'INSUFFICIENT_FUNDS',
                `Insufficient funds on account ${op.from}: available ${funds.available}`,
              );
            }
          }

          const created = await tx.transaction.create({
            data: {
              accountFromId: op.from,
              accountToId: op.to,
              amount: op.amount,
              status: TransactionStatus.COMPLETED,
              idempotencyKey: op.idempotencyKey,
            },
          });
          return [byId, created] as const;
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
          maxWait: 5_000,
          timeout: 10_000,
        },
      );
    } catch (error) {
      // Two requests with the same new key on different accounts: the loser
      // of the unique index race gets the winner's result or a conflict.
      if (op.idempotencyKey !== null && isUniqueViolation(error)) {
        const previous = await this.prisma.transaction.findUnique({
          where: { idempotencyKey: op.idempotencyKey },
        });
        if (previous) {
          return this.receipt(
            this.replay(previous, op),
            await this.accountsOf(previous),
          );
        }
      }
      throw error;
    }

    this.logger.log(
      `${op.kind} tx=${stored.id} from=${op.from ?? '-'} to=${op.to ?? '-'} amount=${stored.amount.toFixed(2)}`,
    );
    return this.receipt(stored, accounts);
  }

  /** Same key and same operation: return the original. Different operation: conflict. */
  private replay(
    previous: StoredTransaction,
    op: Operation,
  ): StoredTransaction {
    const same =
      previous.accountFromId === op.from &&
      previous.accountToId === op.to &&
      previous.amount.eq(op.amount);
    if (!same) {
      throw walletError(
        'IDEMPOTENCY_CONFLICT',
        'idempotencyKey was already used for a different operation',
      );
    }
    return previous;
  }

  private async accountsOf(
    t: StoredTransaction,
  ): Promise<Map<number, Account>> {
    const ids = [t.accountFromId, t.accountToId].filter(
      (id): id is number => id !== null,
    );
    const rows = await this.prisma.account.findMany({
      where: { id: { in: ids } },
      select: { id: true, currency: true },
    });
    return new Map(rows.map((a) => [a.id, a]));
  }

  private receipt(
    t: StoredTransaction,
    accounts: Map<number, Account>,
  ): TransactionReceipt {
    return {
      id: t.id,
      amount: t.amount.toFixed(2),
      status: t.status,
      createdAt: t.createdAt,
      from:
        t.accountFromId === null
          ? null
          : (accounts.get(t.accountFromId) ?? null),
      to: t.accountToId === null ? null : (accounts.get(t.accountToId) ?? null),
    };
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}
