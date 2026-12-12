import { Amplify } from 'aws-amplify';
import { generateClient } from 'aws-amplify/data';
import { getAmplifyDataClientConfig } from '@aws-amplify/backend/function/runtime';
import { env } from '$amplify/env/mcp-server';
import type { Schema } from '../../data/resource';
import { TOKEN_PREFIX, hashToken } from '../shared/tokens';
import { setDataClient, type Principal } from '../shared/agent-tools';

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
setDataClient(client);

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
  const principal = { ownerKey: record.ownerKey, agentName: record.label };
  cache.set(tokenHash, { principal, expires: Date.now() + CACHE_MS });

  const lastUsed = record.lastUsedAt ? Date.parse(record.lastUsedAt) : 0;
  if (Date.now() - lastUsed > LAST_USED_REFRESH_MS) {
    await client.models.ApiToken.update({ id: record.id, lastUsedAt: new Date().toISOString() });
  }
  return principal;
}
