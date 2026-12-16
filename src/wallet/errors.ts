import { GraphQLError } from 'graphql';

export type WalletErrorCode =
  | 'BAD_USER_INPUT'
  | 'NOT_FOUND'
  | 'INSUFFICIENT_FUNDS'
  | 'CURRENCY_MISMATCH'
  | 'IDEMPOTENCY_CONFLICT';

export function walletError(
  code: WalletErrorCode,
  message: string,
): GraphQLError {
  return new GraphQLError(message, { extensions: { code } });
}

export function badInput(message: string): GraphQLError {
  return walletError('BAD_USER_INPUT', message);
}
