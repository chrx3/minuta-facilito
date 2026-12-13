import type { AppSyncResolverHandler } from 'aws-lambda';
import { Amplify } from 'aws-amplify';
import { generateClient } from 'aws-amplify/data';
import { getAmplifyDataClientConfig } from '@aws-amplify/backend/function/runtime';
import { env } from '$amplify/env/issue-api-token';
import type { Schema } from '../../data/resource';
import { MAX_TOKENS_PER_USER, generateToken, hashToken } from '../shared/tokens';
import { collect } from '../shared/paging';

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

type Args = { label: string };
type Result = { ok: boolean; token?: string; error?: string };

export const handler: AppSyncResolverHandler<Args, Result> = async (event) => {
  const caller = event.identity as { sub?: string; username?: string } | null;
  if (!caller?.sub || !caller.username) return { ok: false, error: 'No autenticado' };
  const ownerKey = `${caller.sub}::${caller.username}`;

  const label = event.arguments.label.trim();
  if (!label || label.length > 40) return { ok: false, error: 'El nombre debe tener entre 1 y 40 caracteres' };

  let existing: { id: string }[];
  try {
    existing = await collect(
      (nextToken) =>
        client.models.ApiToken.list({ filter: { ownerKey: { eq: ownerKey } }, limit: 1000, nextToken, selectionSet: ['id'] }),
      MAX_TOKENS_PER_USER,
    );
  } catch (error) {
    console.error('ApiToken.list failed', error);
    return { ok: false, error: 'No pudimos crear el token' };
  }
  if (existing.length >= MAX_TOKENS_PER_USER) {
    return { ok: false, error: `Puedes tener hasta ${MAX_TOKENS_PER_USER} tokens. Revoca uno para crear otro.` };
  }

  const token = generateToken();
  const { errors } = await client.models.ApiToken.create({
    label,
    tokenHash: hashToken(token),
    tokenPreview: `${token.slice(0, 6)}…${token.slice(-4)}`,
    ownerKey,
    owner: ownerKey,
  });
  if (errors) {
    console.error('ApiToken.create failed', JSON.stringify(errors));
    return { ok: false, error: 'No pudimos crear el token' };
  }
  return { ok: true, token };
};
