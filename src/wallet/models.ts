import {
  Field,
  GraphQLISODateTime,
  Int,
  ObjectType,
  registerEnumType,
} from '@nestjs/graphql';
import { TransactionStatus } from '../generated/prisma/client.js';
import { MoneyScalar } from './money.js';

registerEnumType(TransactionStatus, { name: 'TransactionStatus' });

@ObjectType()
export class User {
  @Field(() => Int)
  id!: number;

  @Field()
  name!: string;
}

@ObjectType()
export class Account {
  @Field(() => Int)
  id!: number;

  @Field({ description: 'ISO 4217 code' })
  currency!: string;
}

@ObjectType({ description: 'A statement line of one account' })
export class AccountTransaction {
  @Field(() => Int)
  id!: number;

  @Field(() => MoneyScalar, {
    description:
      'Signed for this account: incoming is positive, outgoing negative',
  })
  amount!: string;

  @Field(() => TransactionStatus)
  status!: TransactionStatus;

  @Field(() => GraphQLISODateTime)
  createdAt!: Date;
}

@ObjectType({
  description:
    'Cash flow of one calendar month (UTC) in one currency. Own-account transfers are excluded; refunds and chargebacks net against the original income or expense.',
})
export class MonthlyStat {
  @Field({ description: 'YYYY-MM, UTC' })
  month!: string;

  @Field()
  currency!: string;

  @Field(() => MoneyScalar)
  income!: string;

  @Field(() => MoneyScalar)
  expense!: string;

  @Field(() => Int, {
    description: 'Transactions counted in income and expense',
  })
  count!: number;
}

@ObjectType({ description: 'Result of a deposit, withdrawal or transfer' })
export class TransactionReceipt {
  @Field(() => Int)
  id!: number;

  @Field(() => MoneyScalar)
  amount!: string;

  @Field(() => TransactionStatus)
  status!: TransactionStatus;

  @Field(() => GraphQLISODateTime)
  createdAt!: Date;

  @Field(() => Account, { nullable: true, description: 'Debited account' })
  from!: Account | null;

  @Field(() => Account, { nullable: true, description: 'Credited account' })
  to!: Account | null;
}
