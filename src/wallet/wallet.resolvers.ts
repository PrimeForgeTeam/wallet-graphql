import {
  Args,
  Context,
  Int,
  Mutation,
  Parent,
  Query,
  ResolveField,
  Resolver,
} from '@nestjs/graphql';
import { PrismaService } from '../prisma/prisma.service.js';
import { badInput } from './errors.js';
import type { GraphQLContext } from './loaders.js';
import {
  Account,
  AccountTransaction,
  MonthlyStat,
  TransactionReceipt,
  User,
} from './models.js';
import { type Money, MoneyScalar } from './money.js';
import { WalletService } from './wallet.service.js';

const MAX_STATEMENT_LIMIT = 500;

@Resolver(() => User)
export class UserResolver {
  constructor(private readonly prisma: PrismaService) {}

  @Query(() => User, {
    nullable: true,
    description: 'Exact, case-sensitive name match',
  })
  async user(@Args('name') name: string): Promise<User | null> {
    if (name.length === 0 || name.length > 200) {
      throw badInput('name must be 1-200 characters');
    }
    return this.prisma.user.findUnique({
      where: { name },
      select: { id: true, name: true },
    });
  }

  @ResolveField(() => [Account])
  accounts(
    @Parent() user: User,
    @Context() ctx: GraphQLContext,
  ): Promise<Account[]> {
    return ctx.loaders.accountsByUser.load(user.id);
  }

  @ResolveField(() => [MonthlyStat])
  monthlyStats(
    @Parent() user: User,
    @Context() ctx: GraphQLContext,
  ): Promise<MonthlyStat[]> {
    return ctx.loaders.monthlyStats.load(user.id);
  }
}

@Resolver(() => Account)
export class AccountResolver {
  @ResolveField(() => MoneyScalar, {
    description: 'Completed incoming minus completed outgoing',
  })
  async balance(
    @Parent() account: Account,
    @Context() ctx: GraphQLContext,
  ): Promise<string> {
    return (await ctx.loaders.funds.load(account.id)).balance;
  }

  @ResolveField(() => MoneyScalar, {
    description: 'Balance minus open outgoing holds',
  })
  async available(
    @Parent() account: Account,
    @Context() ctx: GraphQLContext,
  ): Promise<string> {
    return (await ctx.loaders.funds.load(account.id)).available;
  }

  @ResolveField(() => [AccountTransaction], {
    description: 'Newest first, all statuses',
  })
  transactions(
    @Parent() account: Account,
    @Context() ctx: GraphQLContext,
    @Args('limit', { type: () => Int, defaultValue: 50 }) limit: number,
  ): Promise<AccountTransaction[]> {
    if (limit < 1 || limit > MAX_STATEMENT_LIMIT) {
      throw badInput(`limit must be between 1 and ${MAX_STATEMENT_LIMIT}`);
    }
    return ctx.loaders.statements(limit).load(account.id);
  }
}

@Resolver(() => TransactionReceipt)
export class WalletMutations {
  constructor(private readonly wallet: WalletService) {}

  @Mutation(() => TransactionReceipt, {
    description: 'Credit an account from outside',
  })
  deposit(
    @Args('accountId', { type: () => Int }) accountId: number,
    @Args('amount', { type: () => MoneyScalar }) amount: Money,
    @Args('idempotencyKey', { type: () => String, nullable: true })
    key?: string | null,
  ): Promise<TransactionReceipt> {
    return this.wallet.deposit(accountId, amount, key);
  }

  @Mutation(() => TransactionReceipt, {
    description: 'Debit an account to outside',
  })
  withdraw(
    @Args('accountId', { type: () => Int }) accountId: number,
    @Args('amount', { type: () => MoneyScalar }) amount: Money,
    @Args('idempotencyKey', { type: () => String, nullable: true })
    key?: string | null,
  ): Promise<TransactionReceipt> {
    return this.wallet.withdraw(accountId, amount, key);
  }

  @Mutation(() => TransactionReceipt, {
    description: 'Move money between two accounts of one currency',
  })
  transfer(
    @Args('fromAccountId', { type: () => Int }) fromAccountId: number,
    @Args('toAccountId', { type: () => Int }) toAccountId: number,
    @Args('amount', { type: () => MoneyScalar }) amount: Money,
    @Args('idempotencyKey', { type: () => String, nullable: true })
    key?: string | null,
  ): Promise<TransactionReceipt> {
    return this.wallet.transfer(fromAccountId, toAccountId, amount, key);
  }
}
