import { CustomScalar, Scalar } from '@nestjs/graphql';
import { Kind, ValueNode } from 'graphql';
import { Prisma } from '../generated/prisma/client.js';
import { badInput } from './errors.js';

export type Money = Prisma.Decimal;

const AMOUNT = /^(0|[1-9]\d{0,13})(\.\d{1,2})?$/;

/** Parses a client amount: positive, at most two decimals, below 10^14. */
export function parseAmount(raw: unknown): Money {
  const text = typeof raw === 'number' ? String(raw) : raw;
  if (typeof text !== 'string' || !AMOUNT.test(text)) {
    throw badInput(
      'Amount must be a positive decimal with at most two digits after the point, e.g. "12.34"',
    );
  }
  const amount = new Prisma.Decimal(text);
  if (amount.lte(0)) {
    throw badInput('Amount must be greater than zero');
  }
  return amount;
}

/** Formats a stored or computed amount as a string with exactly two decimals. */
export function formatMoney(value: string | number | Prisma.Decimal): string {
  return new Prisma.Decimal(value).toFixed(2);
}

/**
 * Amounts travel as strings ("2500.10"): a JSON number is a binary double,
 * and money must survive the round trip without 0.30000000000000004.
 */
@Scalar('Money', () => MoneyScalar)
export class MoneyScalar implements CustomScalar<string, Money> {
  description =
    'Decimal amount with two digits after the point, serialized as a string, e.g. "2500.10"';

  serialize(value: unknown): string {
    if (typeof value === 'string' || typeof value === 'number') {
      return formatMoney(value);
    }
    if (value instanceof Prisma.Decimal) {
      return formatMoney(value);
    }
    throw new TypeError('Money cannot represent a non-decimal value');
  }

  parseValue(value: unknown): Money {
    return parseAmount(value);
  }

  parseLiteral(ast: ValueNode): Money {
    if (ast.kind === Kind.STRING || ast.kind === Kind.INT) {
      return parseAmount(ast.value);
    }
    if (ast.kind === Kind.FLOAT) {
      return parseAmount(ast.value);
    }
    throw badInput('Amount must be a string like "12.34"');
  }
}
