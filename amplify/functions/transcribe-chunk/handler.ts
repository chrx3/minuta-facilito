import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { Amplify } from 'aws-amplify';
import { generateClient } from 'aws-amplify/data';
import { getAmplifyDataClientConfig } from '@aws-amplify/backend/function/runtime';
import { env } from '$amplify/env/transcribe-chunk';
import type { Schema } from '../../data/resource';
import { parseChunkKey, segmentId, type Segment } from '../shared/models';
import { transcribeWav } from '../shared/voxtral';

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
const s3 = new S3Client();
const bedrock = new BedrockRuntimeClient();

type Input = { bucket: string; key: string };

// The last blocks of a meeting may still be in live transcription when the pipeline starts.
const PENDING_WAIT_MS = 20_000;
const PENDING_POLL_MS = 1_500;

/** Text already transcribed live for this block, or null when it is missing or failed (older meetings have none). */
async function liveText(meetingId: string, startMs: number, track: Segment['track'], identityId: string) {
  const id = segmentId(meetingId, startMs, track);
  const deadline = Date.now() + PENDING_WAIT_MS;
  for (;;) {
    const { data, errors } = await client.models.TranscriptSegment.get({ id }, { selectionSet: ['status', 'text', 'identityId'] });
    if (errors) {
      console.error('TranscriptSegment.get failed', JSON.stringify(errors));
      return null;
    }
    if (!data || data.identityId !== identityId || data.status === 'ERROR') return null;
    if (data.status === 'DONE') return data.text ?? '';
    if (Date.now() >= deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, PENDING_POLL_MS));
  }
}

export const handler = async ({ bucket, key }: Input): Promise<Segment> => {
  const chunk = parseChunkKey(key);
  if (!chunk) throw new Error(`Unexpected chunk key: ${key}`);
  const { meetingId, startMs, track, identityId } = chunk;

  const reused = await liveText(meetingId, startMs, track, identityId);
  console.log(JSON.stringify({ meetingId, startMs, track, reused: reused !== null }));
  if (reused !== null) return { startMs, track, text: reused };

  const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const text = await transcribeWav(bedrock, await object.Body!.transformToByteArray());

  return { startMs, track, text };
};
