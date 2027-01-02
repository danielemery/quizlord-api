import * as Sentry from '@sentry/node';

import { sentryApolloPlugin } from './sentry-apollo-plugin.js';

const mockSetTransactionName = vi.fn();
const rootSpan = { _type: 'root' };
const activeSpan = { _type: 'active' };

vi.mock('@sentry/node', () => ({
  getCurrentScope: vi.fn(() => ({ setTransactionName: mockSetTransactionName })),
  getActiveSpan: vi.fn(),
  getRootSpan: vi.fn(),
  updateSpanName: vi.fn(),
}));

async function resolveOperation(operationName: string | null) {
  const hooks = await sentryApolloPlugin.requestDidStart!({} as never);
  await hooks!.didResolveOperation!({ operationName } as never);
}

describe('sentry-apollo-plugin', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(Sentry.getActiveSpan).mockReturnValue(activeSpan as never);
    vi.mocked(Sentry.getRootSpan).mockReturnValue(rootSpan as never);
  });

  describe('didResolveOperation', () => {
    it('must name the transaction and root span after the operation', async () => {
      await resolveOperation('GetQuizzes');

      expect(mockSetTransactionName).toHaveBeenCalledWith('POST / (GetQuizzes)');
      expect(Sentry.getRootSpan).toHaveBeenCalledWith(activeSpan);
      expect(Sentry.updateSpanName).toHaveBeenCalledWith(rootSpan, 'POST / (GetQuizzes)');
    });

    it('must still name the transaction when there is no active span', async () => {
      vi.mocked(Sentry.getActiveSpan).mockReturnValue(undefined);

      await resolveOperation('GetQuizzes');

      expect(mockSetTransactionName).toHaveBeenCalledWith('POST / (GetQuizzes)');
      expect(Sentry.updateSpanName).not.toHaveBeenCalled();
    });

    it('must not rename anything for an anonymous operation', async () => {
      await resolveOperation(null);

      expect(mockSetTransactionName).not.toHaveBeenCalled();
      expect(Sentry.updateSpanName).not.toHaveBeenCalled();
    });
  });
});
