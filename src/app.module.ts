import { ApolloServerPluginLandingPageLocalDefault } from '@apollo/server/plugin/landingPage/default';
import { ApolloDriver, ApolloDriverConfig } from '@nestjs/apollo';
import { Logger, Module } from '@nestjs/common';
import { GraphQLModule } from '@nestjs/graphql';
import { GraphQLFormattedError } from 'graphql';
import { HealthController } from './health.controller.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { GraphQLContext, LoaderFactory } from './wallet/loaders.js';
import { WalletModule } from './wallet/wallet.module.js';

const logger = new Logger('GraphQL');

/** Keeps client errors as they are and hides internals of everything else. */
function formatError(
  formatted: GraphQLFormattedError,
  error: unknown,
): GraphQLFormattedError {
  const code = formatted.extensions?.code;
  if (typeof code === 'string' && code !== 'INTERNAL_SERVER_ERROR') {
    const extensions = { ...formatted.extensions };
    delete extensions.stacktrace;
    return { ...formatted, extensions };
  }
  logger.error(
    error instanceof Error ? (error.stack ?? error.message) : String(error),
  );
  return {
    message: 'Internal server error',
    path: formatted.path,
    extensions: { code: 'INTERNAL_SERVER_ERROR' },
  };
}

@Module({
  imports: [
    PrismaModule,
    WalletModule,
    GraphQLModule.forRootAsync<ApolloDriverConfig>({
      driver: ApolloDriver,
      imports: [WalletModule],
      inject: [LoaderFactory],
      useFactory: (loaders: LoaderFactory) => ({
        autoSchemaFile: true,
        sortSchema: true,
        playground: false,
        introspection: true,
        plugins:
          process.env.GRAPHQL_UI === 'true'
            ? [ApolloServerPluginLandingPageLocalDefault()]
            : [],
        context: (): GraphQLContext => ({ loaders: loaders.create() }),
        formatError,
      }),
    }),
  ],
  controllers: [HealthController],
})
export class AppModule {}
