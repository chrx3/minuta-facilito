import type { AppSyncResolverEvent, AppSyncResolverHandler } from 'aws-lambda';
import { ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { ExecutionAlreadyExists, SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import { Amplify } from 'aws-amplify';
import { generateClient } from 'aws-amplify/data';
import { getAmplifyDataClientConfig } from '@aws-amplify/backend/function/runtime';
import { env } from '$amplify/env/start-processing';
import type { Schema } from '../../data/resource';
import { MAX_CHUNKS_PER_MEETING, MAX_MEETINGS_PER_DAY } from '../shared/models';
import { collect } from '../shared/paging';

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
const s3 = new S3Client();
const sfn = new SFNClient();
const AUDIO_BUCKET = process.env.AUDIO_BUCKET!;

// The pipeline gives up after 15 minutes. A meeting still marked as processing well after that was left behind
// (the pipeline ran out of time before it could record the failure), so it may be started again.
const STUCK_AFTER_MS = 20 * 60_000;
// Each retry transcribes the whole meeting again, so a meeting that keeps failing is not retried forever.
const MAX_RETRIES = 3;

type Args = { meetingId: string; identityId: string; timeZone?: string | null };
type Result = { ok: boolean; error?: string };

export const handler: AppSyncResolverHandler<Args, Result> = async (event) => {
  try {
    return await startProcessing(event);
  } catch (error) {
    // Keeps internal error details out of the answer the browser shows.
    console.error('start-processing failed', error);
    return { ok: false, error: 'No pudimos iniciar el procesamiento. Inténtalo de nuevo.' };
  }
};

// The day of the meeting where the user is. In UTC an evening meeting in America already falls on the next day,
// and the minuta would date "mañana" a day late.
function localDate(iso: string, timeZone?: string | null) {
  if (timeZone) {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(iso));
    } catch {
      // Not a time zone this runtime knows: the UTC day is the best guess left.
    }
  }
  return iso.slice(0, 10);
}

async function startProcessing(event: AppSyncResolverEvent<Args>): Promise<Result> {
  const { meetingId, identityId, timeZone } = event.arguments;
  const caller = event.identity as { sub?: string; username?: string } | null;
  if (!caller?.sub || !caller.username) return { ok: false, error: 'No autenticado' };
  // Owner-based auth stores "<sub>::<username>" in DynamoDB, but the data client returns only "<sub>".
  const storedOwner = `${caller.sub}::${caller.username}`;
  if (!/^[\w-]+:[\w-]+$/.test(identityId)) return { ok: false, error: 'identityId inválido' };

  const { data: meeting, errors } = await client.models.Meeting.get({ id: meetingId });
  if (errors) console.error('Meeting.get failed', JSON.stringify(errors));
  const ownedByCaller = meeting?.owner === caller.sub || meeting?.owner === storedOwner;
  if (!meeting || !ownedByCaller) return { ok: false, error: 'Reunión no encontrada' };
  const stuck = meeting.status === 'PROCESSING' && Date.now() - Date.parse(meeting.updatedAt) > STUCK_AFTER_MS;
  // A repeated call (a double click on "Terminar") finds the meeting already on its way.
  if (meeting.status === 'PROCESSING' && !stuck) return { ok: true };
  // ERROR is accepted too: a meeting whose processing failed can be retried with the audio already uploaded.
  if (meeting.status !== 'RECORDING' && meeting.status !== 'ERROR' && !stuck) {
    return { ok: false, error: 'La reunión ya fue procesada' };
  }

  const today = new Date().toISOString().slice(0, 10);
  const todays = await collect(
    (nextToken) =>
      client.models.Meeting.list({
        filter: { owner: { beginsWith: `${caller.sub}::` }, createdAt: { beginsWith: today }, status: { ne: 'RECORDING' } },
        limit: 1000,
        nextToken,
        selectionSet: ['id'],
      }),
    MAX_MEETINGS_PER_DAY + 1,
  );
  // The meeting being retried is already in the count.
  const processedToday = todays.filter((m) => m.id !== meetingId).length;
  if (processedToday >= MAX_MEETINGS_PER_DAY) {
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

  // Step Functions answers a second start with the same name and input as the first while it runs, and refuses
  // the name once that execution is over. So two calls racing for the same meeting (a double click on "Terminar")
  // start the pipeline once, and the retry names double as a counter that needs no extra field in the meeting.
  const baseName = meetingId.replace(/[^\w-]/g, '_').slice(0, 60);
  const firstRun = meeting.status === 'RECORDING';
  const names = firstRun ? [`${baseName}-first`] : Array.from({ length: MAX_RETRIES }, (_, i) => `${baseName}-retry-${i + 1}`);
  const input = JSON.stringify({
    meetingId,
    owner: storedOwner,
    meetingDate: localDate(meeting.startedAt ?? meeting.createdAt, timeZone),
    chunks,
  });
  let started = false;
  for (const name of names) {
    try {
      await sfn.send(new StartExecutionCommand({ stateMachineArn: process.env.PIPELINE_ARN!, name, input }));
      started = true;
      break;
    } catch (error) {
      if (!(error instanceof ExecutionAlreadyExists)) throw error;
    }
  }
  if (!started) {
    // The first run already happened: nothing to start. Every retry was used: the meeting has to be recorded again.
    return firstRun ? { ok: true } : { ok: false, error: 'Ya reintentamos esta reunión varias veces. Grábala de nuevo.' };
  }
  const { errors: updateErrors } = await client.models.Meeting.update({ id: meetingId, status: 'PROCESSING', errorMessage: null });
  if (updateErrors) console.error('Meeting.update failed', JSON.stringify(updateErrors));
  return { ok: true };
}
