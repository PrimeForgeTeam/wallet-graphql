import { Injectable } from '@nestjs/common';
import DataLoader from 'dataloader';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  AccountFunds,
  LedgerRepository,
  StatementLine,
  UserMonthlyStat,
  ZERO_FUNDS,
} from './ledger.repository.js';
import { Account } from './models.js';

/**
 * Per-request batching: one SQL query per field per request, however many
 * accounts or users the query touches. Created fresh for every request, so
 * nothing is cached between requests or replicas.
 */
export interface Loaders {
  accountsByUser: DataLoader<number, Account[]>;
  funds: DataLoader<number, Omit<AccountFunds, 'accountId'>>;
  monthlyStats: DataLoader<number, UserMonthlyStat[]>;
  statements(limit: number): DataLoader<number, StatementLine[]>;
}

export interface GraphQLContext {
  loaders: Loaders;
}

function groupBy<T, K>(items: readonly T[], key: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const k = key(item);
    const group = groups.get(k);
    if (group) group.push(item);
    else groups.set(k, [item]);
  }
  return groups;
}

@Injectable()
export class LoaderFactory {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerRepository,
  ) {}

  create(): Loaders {
    const statementLoaders = new Map<
      number,
      DataLoader<number, StatementLine[]>
    >();

    return {
      accountsByUser: new DataLoader(async (userIds) => {
        const accounts = await this.prisma.account.findMany({
          where: { userId: { in: [...userIds] } },
          select: { id: true, userId: true, currency: true },
          orderBy: { id: 'asc' },
        });
        const byUser = groupBy(accounts, (a) => a.userId);
        return userIds.map((id) =>
          (byUser.get(id) ?? []).map(({ id: accountId, currency }) => ({
            id: accountId,
            currency,
          })),
        );
      }),

      funds: new DataLoader(async (accountIds) => {
        const rows = await this.ledger.funds(accountIds);
        const byAccount = new Map(rows.map((r) => [r.accountId, r]));
        return accountIds.map((id) => byAccount.get(id) ?? ZERO_FUNDS);
      }),

      monthlyStats: new DataLoader(async (userIds) => {
        const rows = await this.ledger.monthlyStats(userIds);
        const byUser = groupBy(rows, (r) => r.userId);
        return userIds.map((id) => byUser.get(id) ?? []);
      }),

      statements: (limit: number) => {
        let loader = statementLoaders.get(limit);
        if (!loader) {
          loader = new DataLoader(async (accountIds) => {
            const rows = await this.ledger.statements(accountIds, limit);
            const byAccount = groupBy(rows, (r) => r.accountId);
            return accountIds.map((id) => byAccount.get(id) ?? []);
          });
          statementLoaders.set(limit, loader);
        }
        return loader;
      },
    };
  }
}
