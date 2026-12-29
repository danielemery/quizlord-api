import jwt, { JwtHeader, SigningKeyCallback, VerifyOptions } from 'jsonwebtoken';
import jwksClient, { RsaSigningKey, SigningKeyNotFoundError } from 'jwks-rsa';

import { logger } from '../util/logger.js';
import { UnauthenticatedError } from './authentication.errors.js';

export class AuthenticationService {
  #client: jwksClient.JwksClient;
  #options: VerifyOptions;

  constructor(auth0Domain: string, auth0Audience: string) {
    this.#client = jwksClient({
      jwksUri: `https://${auth0Domain}/.well-known/jwks.json`,
    });
    this.#options = {
      algorithms: ['RS256'],
      audience: auth0Audience,
      issuer: `https://${auth0Domain}/`,
    };
  }

  async verifyToken(token: string): Promise<string | jwt.Jwt | jwt.JwtPayload | undefined> {
    if (!token) {
      throw new UnauthenticatedError('Authentication token is missing');
    }

    return new Promise((resolve, reject) => {
      // jsonwebtoken reports a failed key lookup as an invalid token, so keep the original error
      let keyLookupError: Error | null = null;
      const getKey = (header: JwtHeader, callback: SigningKeyCallback) => {
        this.#getKey(header, (error, key) => {
          if (error && !(error instanceof SigningKeyNotFoundError)) {
            keyLookupError = error;
          }
          callback(error, key);
        });
      };

      jwt.verify(token, getKey, this.#options, function (error, result) {
        if (keyLookupError) {
          reject(keyLookupError);
        } else if (error instanceof jwt.TokenExpiredError) {
          reject(new UnauthenticatedError('Authentication token has expired'));
        } else if (error) {
          reject(new UnauthenticatedError('Authentication token is invalid'));
        } else {
          resolve(result);
        }
      });
    });
  }

  #getKey(header: JwtHeader, callback: SigningKeyCallback) {
    this.#client.getSigningKey(header.kid, function (err, key) {
      if (err) {
        // An unknown key id comes from the token, so it is not worth reporting
        if (!(err instanceof SigningKeyNotFoundError)) {
          logger.error('Error loading jwt signing key', { exception: err });
        }
        callback(err);
      } else {
        const signingKey = (key as RsaSigningKey).rsaPublicKey;
        callback(null, signingKey);
      }
    });
  }
}
