import { GraphQLError } from 'graphql';

/**
 * The request did not carry a usable token.
 * The error code and status let clients tell this apart from a server fault.
 */
export class UnauthenticatedError extends GraphQLError {
  constructor(message: string) {
    super(message, { extensions: { code: 'UNAUTHENTICATED', http: { status: 401 } } });
  }
}
