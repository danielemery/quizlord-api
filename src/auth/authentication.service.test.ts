import { generateKeyPairSync } from 'crypto';
import jwt from 'jsonwebtoken';
import { SigningKeyNotFoundError } from 'jwks-rsa';

import { logger } from '../util/logger.js';
import { UnauthenticatedError } from './authentication.errors.js';
import { AuthenticationService } from './authentication.service.js';

const { getSigningKey } = vi.hoisted(() => ({ getSigningKey: vi.fn() }));
vi.mock('jwks-rsa', async (importOriginal) => ({
  ...(await importOriginal<typeof import('jwks-rsa')>()),
  default: () => ({ getSigningKey }),
}));
vi.mock('../util/logger.js', () => ({ logger: { error: vi.fn() } }));

const generateKeys = () =>
  generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
const { publicKey, privateKey } = generateKeys();

const signToken = (options: jwt.SignOptions = {}, key = privateKey) =>
  jwt.sign({ sub: 'user' }, key, {
    algorithm: 'RS256',
    keyid: 'key-1',
    audience: 'quizlord',
    issuer: 'https://auth.example.com/',
    expiresIn: '1h',
    ...options,
  });

describe('authentication', () => {
  describe('authentication.service', () => {
    const sut = new AuthenticationService('auth.example.com', 'quizlord');

    beforeEach(() => {
      vi.clearAllMocks();
      getSigningKey.mockImplementation((_kid, callback) => callback(null, { rsaPublicKey: publicKey }));
    });

    describe('verifyToken', () => {
      it('must return the payload of a valid token', async () => {
        await expect(sut.verifyToken(signToken())).resolves.toMatchObject({ sub: 'user' });
      });

      it.each([
        ['missing', '', 'Authentication token is missing'],
        ['malformed', 'not-a-jwt', 'Authentication token is invalid'],
        ['expired', signToken({ expiresIn: -10 }), 'Authentication token has expired'],
        ['for another audience', signToken({ audience: 'other' }), 'Authentication token is invalid'],
        ['signed with another key', signToken({}, generateKeys().privateKey), 'Authentication token is invalid'],
      ])('must throw an unauthenticated error if the token is %s', async (_case, token, message) => {
        const error = await sut.verifyToken(token).catch((e: unknown) => e);

        expect(error).toBeInstanceOf(UnauthenticatedError);
        expect(error).toMatchObject({ message, extensions: { code: 'UNAUTHENTICATED', http: { status: 401 } } });
        expect(logger.error).not.toHaveBeenCalled();
      });

      it('must not report a token with an unknown key id', async () => {
        getSigningKey.mockImplementation((_kid, callback) => callback(new SigningKeyNotFoundError('unknown')));

        await expect(sut.verifyToken(signToken())).rejects.toBeInstanceOf(UnauthenticatedError);
        expect(logger.error).not.toHaveBeenCalled();
      });

      it('must report and rethrow the original error if the signing keys cannot be loaded', async () => {
        const failure = new Error('connect ECONNREFUSED');
        getSigningKey.mockImplementation((_kid, callback) => callback(failure));

        await expect(sut.verifyToken(signToken())).rejects.toBe(failure);
        expect(logger.error).toHaveBeenCalledWith('Error loading jwt signing key', { exception: failure });
      });
    });
  });
});
