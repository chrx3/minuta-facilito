import type { EventBridgeEvent } from 'aws-lambda';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { Amplify } from 'aws-amplify';
import { generateClient } from 'aws-amplify/data';
import { getAmplifyDataClientConfig } from '@aws-amplify/backend/function/runtime';
import { env } from '$amplify/env/live-transcribe';
import type { Schema } from '../../data/resource';
import { MAX_CHUNKS_PER_MEETING, MIN_CHUNK_SPEECH_SECONDS, parseChunkKey, segmentId } from '../shared/models';
import { speechSeconds, transcribeWav } from '../shared/voxtral';

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
const s3 = new S3Client();
const bedrock = new BedrockRuntimeClient();
const AUDIO_BUCKET = process.env.AUDIO_BUCKET!;

type ObjectCreated = EventBridgeEvent<'Object Created', { bucket: { name: string }; object: { key: string } }>;

// The data client may return the owner as "<sub>" alone; records are stored as "<sub>::<username>".
// Users sign in with their email, so Cognito generates a username equal to the sub.
function storedOwner(owner: string) {
  return owner.includes('::') ? owner : `${owner}::${owner}`;
}

async function meetingSegments(meetingId: string) {
  const all: { id: string; status: string | null; identityId: string | null }[] = [];
  let nextToken: string | null | undefined;
  do {
    const page = await client.models.TranscriptSegment.listTranscriptSegmentByMeetingIdAndStartMs(
      { meetingId },
      { selectionSet: ['id', 'status', 'identityId'], limit: 1000, nextToken },
    );
    if (page.errors) throw new Error(`TranscriptSegment list failed: ${JSON.stringify(page.errors)}`);
    all.push(...page.data);
    nextToken = page.nextToken;
  } while (nextToken && all.length <= MAX_CHUNKS_PER_MEETING);
  return all;
}

/**
 * Transcribes a meeting block as soon as the browser (or the desktop app) uploads it, so the recorder
 * shows the conversation while it happens and the final pipeline can reuse the text.
 * Never throws for an unusable block: a failed segment is simply transcribed again by the pipeline.
 */
export const handler = async (event: ObjectCreated) => {
  const key = decodeURIComponent(event.detail.object.key.replace(/\+/g, ' '));
  const chunk = parseChunkKey(key);
  if (event.detail.bucket.name !== AUDIO_BUCKET || !chunk) return;
  const { meetingId, startMs, track, identityId } = chunk;

  const { data: meeting, errors } = await client.models.Meeting.get({ id: meetingId }, { selectionSet: ['id', 'owner', 'status'] });
  if (errors) throw new Error(`Meeting.get failed: ${JSON.stringify(errors)}`);
  if (!meeting?.owner || (meeting.status !== 'RECORDING' && meeting.status !== 'PROCESSING')) return;

  const existing = await meetingSegments(meetingId);
  // The first folder that wrote to a meeting owns its segments: audio dropped by anyone else is ignored.
  if (existing.some((s) => s.identityId && s.identityId !== identityId)) {
    console.warn('Block from another identity ignored', { meetingId });
    return;
  }
  const id = segmentId(meetingId, startMs, track);
  const current = existing.find((s) => s.id === id);
  // DONE, or PENDING in another invocation of a redelivered event.
  if (current && current.status !== 'ERROR') return;
  if (!current && existing.length >= MAX_CHUNKS_PER_MEETING) return;

  const claim = current
    ? await client.models.TranscriptSegment.update({ id, status: 'PENDING' })
    : await client.models.TranscriptSegment.create({
        id,
        meetingId,
        startMs,
        track,
        identityId,
        status: 'PENDING',
        owner: storedOwner(meeting.owner),
      });
  // A concurrent invocation created it first (the create is conditional on the id not existing).
  if (!claim.data) return;

  try {
    const object = await s3.send(new GetObjectCommand({ Bucket: AUDIO_BUCKET, Key: key }));
    const wav = await object.Body!.transformToByteArray();
    // Voxtral makes up text for clips with barely any speech: those count as transcribed, with no text.
    const text = speechSeconds(wav) < MIN_CHUNK_SPEECH_SECONDS ? '' : await transcribeWav(bedrock, wav);
    await client.models.TranscriptSegment.update({ id, status: 'DONE', text });
  } catch (error) {
    console.error('Live transcription failed', { meetingId, startMs, track, error });
    await client.models.TranscriptSegment.update({ id, status: 'ERROR' });
  }
};
