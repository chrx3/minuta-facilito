import { AdminGetUserCommand, CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';

const cognito = new CognitoIdentityProviderClient();
const cache = new Map<string, string>();

/** True when a record's owner, as the data client returns it, is this caller ("<sub>::<username>" stored). */
export function isOwner(owner: string | null | undefined, sub: string, username: string) {
  return !!owner && (owner === `${sub}::${username}` || owner === username || owner === sub);
}

/**
 * The owner as owner-based auth stores it, "<sub>::<username>". Read through IAM, the data client returns only
 * the username part. Email users have a username equal to their sub, but Google users' is "google_<id>", so the
 * sub is looked up in the user pool (USER_POOL_ID) instead of guessed.
 */
export async function storedOwner(owner: string) {
  if (owner.includes('::')) return owner;
  const cached = cache.get(owner);
  if (cached) return cached;
  const user = await cognito.send(new AdminGetUserCommand({ UserPoolId: process.env.USER_POOL_ID!, Username: owner }));
  const sub = user.UserAttributes?.find((a) => a.Name === 'sub')?.Value;
  if (!sub) throw new Error('Owner not found in the user pool');
  const stored = `${sub}::${owner}`;
  cache.set(owner, stored);
  return stored;
}
