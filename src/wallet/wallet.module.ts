import { Module } from '@nestjs/common';
import { LedgerRepository } from './ledger.repository.js';
import { LoaderFactory } from './loaders.js';
import { MoneyScalar } from './money.js';
import {
  AccountResolver,
  UserResolver,
  WalletMutations,
} from './wallet.resolvers.js';
import { WalletService } from './wallet.service.js';

@Module({
  providers: [
    MoneyScalar,
    LedgerRepository,
    LoaderFactory,
    WalletService,
    UserResolver,
    AccountResolver,
    WalletMutations,
  ],
  exports: [LoaderFactory],
})
export class WalletModule {}
