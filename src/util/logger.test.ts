import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { logger } from './logger.js';

vi.mock('@sentry/node');

describe('logger', () => {
  describe('error', () => {
    const consoleError = vi.spyOn(console, 'error');

    beforeEach(() => {
      consoleError.mockImplementation(() => undefined);
    });

    afterEach(() => {
      consoleError.mockReset();
    });

    it.each([
      ['an Error', new Error('boom'), 'boom'],
      ['a string', 'boom', 'boom'],
      ['a plain object', { code: 42 }, '{ code: 42 }'],
    ])('must log a readable description of %s', (_, exception, expected) => {
      logger.error('Something failed', { exception });

      const entry = JSON.parse(consoleError.mock.calls[0][0] as string) as { error: string };
      expect(entry.error).toBe(expected);
    });
  });
});
