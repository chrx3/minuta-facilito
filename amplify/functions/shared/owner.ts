import { CognitoIdentityProviderClient, ListUsersCommand } from '@aws-sdk/client-cognito-identity-provider';

const cognito = new CognitoIdentityProviderClient();
const cache = new Map<string, string>();

/**
 * The owner as owner-based auth stores it, "<sub>::<username>". Read through IAM, the data client may return
 * only "<sub>". Email users have a username equal to their sub, but Google users' is "google_<id>", so it is
 * looked up in the user pool (USER_POOL_ID) instead of guessed.
 */
export async function storedOwner(owner: string) {
  if (owner.includes('::')) return owner;
  const cached = cache.get(owner);
  if (cached) return cached;
  const { Users = [] } = await cognito.send(
    new ListUsersCommand({ UserPoolId: process.env.USER_POOL_ID!, Filter: `sub = "${owner.replace(/["\\]/g, '')}"`, Limit: 1 }),
  );
  const username = Users[0]?.Username;
  if (!username) throw new Error('Owner not found in the user pool');
  const stored = `${owner}::${username}`;
  cache.set(owner, stored);
  return stored;
}
