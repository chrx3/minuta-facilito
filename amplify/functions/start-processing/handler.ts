import type { AppSyncResolverEvent, EventBridgeEvent } from 'aws-lambda';
import { HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { ExecutionAlreadyExists, SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import { Amplify } from 'aws-amplify';
import { generateClient } from 'aws-amplify/data';
import { getAmplifyDataClientConfig } from '@aws-amplify/backend/function/runtime';
import { env } from '$amplify/env/start-processing';
import type { Schema } from '../../data/resource';
import { MAX_MEETINGS_PER_DAY, manifestKey, sourcePrefix } from '../shared/models';
import { collect } from '../shared/paging';
import { storedOwner as resolveOwner } from '../shared/owner';

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
const s3 = new S3Client();
const sfn = new SFNClient();
const AUDIO_BUCKET = process.env.AUDIO_BUCKET!;

// The pipeline gives up after 3 hours (a 12-hour meeting fits well within that). A meeting still marked as
// processing after that was left behind (the pipeline ran out of time before it could record the failure),
// so it may be started again.
const STUCK_AFTER_MS = 200 * 60_000;
// Each retry transcribes the whole meeting again, so a meeting that keeps failing is not retried forever.
const MAX_RETRIES = 3;

type Args = { meetingId: string; identityId: string; timeZone?: string | null };
type Result = { ok: boolean; error?: string };

type SourceUploaded = EventBridgeEvent<'Object Created', { bucket: { name: string }; object: { key: string } }>;

export const handler = async (event: AppSyncResolverEvent<Args> | SourceUploaded): Promise<Result> => {
  try {
    return 'detail-type' in event ? await startFromUpload(event) : await startProcessing(event);
  } catch (error) {
    // Keeps internal error details out of the answer the browser shows.
    console.error('start-processing failed', error);
    return { ok: false, error: 'No pudimos iniciar el procesamiento. Inténtalo de nuevo.' };
  }
};

/**
 * An uploaded file starts its own processing as soon as it lands in S3: a phone that leaves the page right
 * after the upload (or a tab the browser puts to sleep) would otherwise never send processMeeting.
 * Whichever of the two arrives first starts the pipeline; the other finds it running.
 */
async function startFromUpload(event: SourceUploaded): Promise<Result> {
  const key = decodeURIComponent(event.detail.object.key.replace(/\+/g, ' '));
  const match = key.match(/^meetings\/([\w-]+:[\w-]+)\/([\w-]+)\/source\/[^/]+$/);
  if (event.detail.bucket.name !== AUDIO_BUCKET || !match) return { ok: false };
  const [, identityId, meetingId] = match;
  const { data: meeting, errors } = await client.models.Meeting.get({ id: meetingId });
  if (errors) console.error('Meeting.get failed', JSON.stringify(errors));
  // Only the owner's own identity folder may start a meeting, and the stored owner must say who that is.
  if (!meeting?.owner || meeting.identityId !== identityId || meeting.status !== 'RECORDING') {
    console.warn('Upload does not start a meeting', { meetingId, status: meeting?.status, sameIdentity: meeting?.identityId === identityId });
    return { ok: false };
  }
  // The browser sends its time zone with the file (see uploadRecordingFile), for relative dates in the minuta.
  const head = await s3.send(new HeadObjectCommand({ Bucket: AUDIO_BUCKET, Key: key }));
  const owner = await resolveOwner(meeting.owner);
  const [sub] = owner.split('::');
  return startPipeline(meeting, { meetingId, identityId, storedOwner: owner, sub, timeZone: head.Metadata?.timezone });
}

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
  return startPipeline(meeting, { meetingId, identityId, storedOwner, sub: caller.sub, timeZone });
}

type MeetingRecord = { status?: string | null; updatedAt: string; startedAt?: string | null; createdAt: string };
type Start = { meetingId: string; identityId: string; storedOwner: string; sub: string; timeZone?: string | null };

async function startPipeline(meeting: MeetingRecord, { meetingId, identityId, storedOwner, sub, timeZone }: Start): Promise<Result> {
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
        filter: { owner: { beginsWith: `${sub}::` }, createdAt: { beginsWith: today }, status: { ne: 'RECORDING' } },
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
  const keys: string[] = [];
  let continuationToken: string | undefined;
  do {
    const listed = await s3.send(new ListObjectsV2Command({ Bucket: AUDIO_BUCKET, Prefix: prefix, ContinuationToken: continuationToken }));
    keys.push(...(listed.Contents ?? []).map((o) => o.Key!));
    continuationToken = listed.IsTruncated ? listed.NextContinuationToken : undefined;
  } while (continuationToken);

  // A recording arrives as speech blocks; an uploaded file arrives whole, and the pipeline cuts it first.
  const chunks = keys.filter((key) => key.slice(prefix.length).match(/^\d+-(mic|sys)\.wav$/));
  const sourceKey = chunks.length ? null : (keys.find((key) => key.startsWith(sourcePrefix(identityId, meetingId))) ?? null);
  if (chunks.length === 0 && !sourceKey) {
    // Nothing to transcribe will ever arrive: close the meeting instead of leaving it marked as recording.
    const errorMessage = 'No se grabó audio con voz en esta reunión.';
    await client.models.Meeting.update({ id: meetingId, status: 'ERROR', errorMessage });
    return { ok: false, error: errorMessage };
  }
  const manifest = manifestKey(identityId, meetingId);
  // The block list goes to S3, where Step Functions reads it: in the execution input it would cap the meeting's length.
  if (chunks.length) {
    await s3.send(
      new PutObjectCommand({
        Bucket: AUDIO_BUCKET,
        Key: manifest,
        Body: JSON.stringify(chunks.sort().map((key) => ({ bucket: AUDIO_BUCKET, key }))),
        ContentType: 'application/json',
      }),
    );
  }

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
    identityId,
    bucket: AUDIO_BUCKET,
    manifestKey: manifest,
    sourceKey,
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
