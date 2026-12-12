import type { AppSyncResolverHandler } from 'aws-lambda';
import { ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import { Amplify } from 'aws-amplify';
import { generateClient } from 'aws-amplify/data';
import { getAmplifyDataClientConfig } from '@aws-amplify/backend/function/runtime';
import { env } from '$amplify/env/start-processing';
import type { Schema } from '../../data/resource';
import { MAX_CHUNKS_PER_MEETING, MAX_MEETINGS_PER_DAY } from '../shared/models';

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
const s3 = new S3Client();
const sfn = new SFNClient();
const AUDIO_BUCKET = process.env.AUDIO_BUCKET!;

type Args = { meetingId: string; identityId: string };
type Result = { ok: boolean; error?: string };

export const handler: AppSyncResolverHandler<Args, Result> = async (event) => {
  const { meetingId, identityId } = event.arguments;
  const caller = event.identity as { sub?: string } | null;
  if (!caller?.sub) return { ok: false, error: 'No autenticado' };
  if (!/^[\w-]+:[\w-]+$/.test(identityId)) return { ok: false, error: 'identityId inválido' };

  const { data: meeting } = await client.models.Meeting.get({ id: meetingId });
  // Owner-based auth stores the owner as "<sub>::<username>".
  if (!meeting || !meeting.owner?.startsWith(`${caller.sub}::`)) return { ok: false, error: 'Reunión no encontrada' };
  if (meeting.status !== 'RECORDING') return { ok: false, error: 'La reunión ya fue procesada' };

  const today = new Date().toISOString().slice(0, 10);
  const { data: todays } = await client.models.Meeting.list({
    filter: { owner: { eq: meeting.owner }, createdAt: { beginsWith: today }, status: { ne: 'RECORDING' } },
  });
  if (todays.length >= MAX_MEETINGS_PER_DAY) {
    return { ok: false, error: `Llegaste al límite de ${MAX_MEETINGS_PER_DAY} reuniones procesadas por día` };
  }

  const prefix = `meetings/${identityId}/${meetingId}/`;
  const listed = await s3.send(new ListObjectsV2Command({ Bucket: AUDIO_BUCKET, Prefix: prefix }));
  const chunks = (listed.Contents ?? [])
    .map((o) => o.Key!)
    .filter((key) => /\/\d+-(mic|sys)\.wav$/.test(key))
    .map((key) => ({ bucket: AUDIO_BUCKET, key }));
  if (chunks.length === 0) return { ok: false, error: 'No se encontró audio con voz para esta reunión' };
  if (chunks.length > MAX_CHUNKS_PER_MEETING) return { ok: false, error: 'La reunión supera los 60 minutos permitidos' };

  await client.models.Meeting.update({ id: meetingId, status: 'PROCESSING' });
  await sfn.send(
    new StartExecutionCommand({
      stateMachineArn: process.env.PIPELINE_ARN!,
      input: JSON.stringify({
        meetingId,
        owner: meeting.owner,
        meetingDate: (meeting.startedAt ?? meeting.createdAt).slice(0, 10),
        chunks,
      }),
    }),
  );
  return { ok: true };
};
