import { Amplify } from 'aws-amplify';
import { generateClient } from 'aws-amplify/data';
import { getAmplifyDataClientConfig } from '@aws-amplify/backend/function/runtime';
import { env } from '$amplify/env/mcp-server';
import type { Schema } from '../../data/resource';
import { TOKEN_PREFIX, hashToken } from '../shared/tokens';

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
export const client = generateClient<Schema>();

export type Principal = {
  tokenId: string;
  // "<sub>::<username>", the value owner-based auth stores in DynamoDB.
  ownerKey: string;
  // Shown on the board as the author of the agent's notes.
  agentName: string;
};

// Revoked tokens stop working once their cache entry expires.
const CACHE_MS = 30_000;
const LAST_USED_REFRESH_MS = 10 * 60_000;
const cache = new Map<string, { principal: Principal; expires: number }>();

export async function authenticate(token: string): Promise<Principal | null> {
  if (!token.startsWith(TOKEN_PREFIX) || token.length > 100) return null;
  const tokenHash = hashToken(token);
  const cached = cache.get(tokenHash);
  if (cached && cached.expires > Date.now()) return cached.principal;

  const { data, errors } = await client.models.ApiToken.listApiTokenByTokenHash({ tokenHash });
  if (errors) console.error('ApiToken lookup failed', JSON.stringify(errors));
  const record = data?.[0];
  if (!record) {
    cache.delete(tokenHash);
    return null;
  }
  const principal = { tokenId: record.id, ownerKey: record.ownerKey, agentName: record.label };
  cache.set(tokenHash, { principal, expires: Date.now() + CACHE_MS });

  const lastUsed = record.lastUsedAt ? Date.parse(record.lastUsedAt) : 0;
  if (Date.now() - lastUsed > LAST_USED_REFRESH_MS) {
    await client.models.ApiToken.update({ id: record.id, lastUsedAt: new Date().toISOString() });
  }
  return principal;
}

// The data client may return the owner as "<sub>" or as the stored "<sub>::<username>".
export function isOwnedBy(owner: string | null | undefined, principal: Principal) {
  return !!owner && (owner === principal.ownerKey || owner === principal.ownerKey.split('::')[0]);
}

type Page<T> = { data: T[]; nextToken?: string | null; errors?: unknown };

// Filtered list calls scan a page and then filter it, so a page can come back empty with more to read.
export async function collect<T>(fetchPage: (nextToken: string | null) => Promise<Page<T>>, max = 2000) {
  const items: T[] = [];
  let nextToken: string | null = null;
  do {
    const page: Page<T> = await fetchPage(nextToken);
    if (page.errors) throw new Error(`List failed: ${JSON.stringify(page.errors)}`);
    items.push(...page.data);
    nextToken = page.nextToken ?? null;
  } while (nextToken && items.length < max);
  return items;
}
