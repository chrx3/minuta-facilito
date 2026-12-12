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
  const caller = event.identity as { sub?: string; username?: string } | null;
  if (!caller?.sub || !caller.username) return { ok: false, error: 'No autenticado' };
  // Owner-based auth stores "<sub>::<username>" in DynamoDB, but the data client returns only "<sub>".
  const storedOwner = `${caller.sub}::${caller.username}`;
  if (!/^[\w-]+:[\w-]+$/.test(identityId)) return { ok: false, error: 'identityId inválido' };

  const { data: meeting, errors } = await client.models.Meeting.get({ id: meetingId });
  if (errors) console.error('Meeting.get failed', JSON.stringify(errors));
  const ownedByCaller = meeting?.owner === caller.sub || meeting?.owner === storedOwner;
  if (!meeting || !ownedByCaller) return { ok: false, error: 'Reunión no encontrada' };
  if (meeting.status !== 'RECORDING') return { ok: false, error: 'La reunión ya fue procesada' };

  const today = new Date().toISOString().slice(0, 10);
  const { data: todays } = await client.models.Meeting.list({
    filter: { owner: { beginsWith: `${caller.sub}::` }, createdAt: { beginsWith: today }, status: { ne: 'RECORDING' } },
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
  if (chunks.length === 0) {
    // Nothing to transcribe will ever arrive: close the meeting instead of leaving it marked as recording.
    const errorMessage = 'No se grabó audio con voz en esta reunión.';
    await client.models.Meeting.update({ id: meetingId, status: 'ERROR', errorMessage });
    return { ok: false, error: errorMessage };
  }
  if (chunks.length > MAX_CHUNKS_PER_MEETING) return { ok: false, error: 'La reunión supera los 60 minutos permitidos' };

  await client.models.Meeting.update({ id: meetingId, status: 'PROCESSING' });
  await sfn.send(
    new StartExecutionCommand({
      stateMachineArn: process.env.PIPELINE_ARN!,
      input: JSON.stringify({
        meetingId,
        owner: storedOwner,
        meetingDate: (meeting.startedAt ?? meeting.createdAt).slice(0, 10),
        chunks,
      }),
    }),
  );
  return { ok: true };
};
