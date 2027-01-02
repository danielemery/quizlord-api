import type { ApolloServerPlugin } from '@apollo/server';
import * as Sentry from '@sentry/node';

import type { QuizlordContext } from './index.js';

export const sentryApolloPlugin: ApolloServerPlugin<QuizlordContext> = {
  async requestDidStart() {
    return {
      async didResolveOperation(ctx) {
        // Resolved after parsing, so it covers operation names inferred from the document.
        if (!ctx.operationName) {
          return;
        }
        const name = `POST / (${ctx.operationName})`;

        // Names error events.
        Sentry.getCurrentScope().setTransactionName(name);

        // Names the trace; the GraphQL integration no longer renames the root span.
        const activeSpan = Sentry.getActiveSpan();
        if (activeSpan) {
          Sentry.updateSpanName(Sentry.getRootSpan(activeSpan), name);
        }
      },

      async didEncounterErrors(ctx) {
        // Skip if we couldn't parse the operation
        if (!ctx.operation) {
          return;
        }

        for (const error of ctx.errors) {
          // Skip client errors (validation, bad input, etc.)
          if (error.extensions?.code && error.extensions.code !== 'INTERNAL_SERVER_ERROR') {
            continue;
          }

          Sentry.withScope((scope) => {
            // Set user context if available
            if (ctx.contextValue.userId) {
              scope.setUser({
                id: ctx.contextValue.userId,
                email: ctx.contextValue.email,
                username: ctx.contextValue.userName,
              });
            }

            // Add GraphQL-specific tags
            scope.setTag('graphql.operation', ctx.operation?.operation);
            scope.setTag('graphql.operationName', ctx.operationName ?? 'anonymous');

            // Add GraphQL context
            scope.setContext('graphql', {
              query: ctx.request.query,
              variables: ctx.request.variables,
              errorPath: error.path,
            });

            Sentry.captureException(error.originalError ?? error);
          });
        }
      },
    };
  },
};
