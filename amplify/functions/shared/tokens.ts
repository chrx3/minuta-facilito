import { createHash, randomBytes } from 'node:crypto';

export const TOKEN_PREFIX = 'mf_';
export const MAX_TOKENS_PER_USER = 5;

export function generateToken() {
  return `${TOKEN_PREFIX}${randomBytes(24).toString('base64url')}`;
}

export function hashToken(token: string) {
  return createHash('sha256').update(token).digest('hex');
}
