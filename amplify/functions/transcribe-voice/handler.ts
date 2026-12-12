import type { AppSyncResolverHandler } from 'aws-lambda';
import { DeleteObjectCommand, GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { Amplify } from 'aws-amplify';
import { generateClient } from 'aws-amplify/data';
import { getAmplifyDataClientConfig } from '@aws-amplify/backend/function/runtime';
import { env } from '$amplify/env/transcribe-voice';
import type { Schema } from '../../data/resource';
import { MAX_VOICE_NOTE_SECONDS, MAX_VOICE_NOTES_PER_DAY } from '../shared/models';
import { transcribeWav } from '../shared/voxtral';

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
const s3 = new S3Client();
const bedrock = new BedrockRuntimeClient();
const AUDIO_BUCKET = process.env.AUDIO_BUCKET!;

// 16 kHz, 16-bit mono WAV: 32 000 bytes per second after the 44-byte header.
const BYTES_PER_SECOND = 32_000;
const VOICE_PATH = /^meetings\/[\w-]+:[\w-]+\/voice\/[0-9a-f-]{36}\.wav$/;

// Voxtral makes up text for silent clips (the browser filters them too, but the API is reachable without it).
const FRAME_SAMPLES = 480;
const SPEECH_RMS = 0.01;
const MIN_SPEECH_SECONDS = 0.5;

/** Seconds of 30 ms frames loud enough to be speech, in a 16 kHz 16-bit mono WAV. */
function speechSeconds(wav: Uint8Array) {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  // Skip any chunk before "data" (some encoders add LIST or FLLR chunks).
  let offset = 12;
  while (offset + 8 <= wav.length) {
    const id = String.fromCharCode(...wav.subarray(offset, offset + 4));
    const size = view.getUint32(offset + 4, true);
    if (id === 'data') break;
    offset += 8 + size + (size % 2);
  }
  const start = offset + 8;
  const samples = Math.floor((wav.length - start) / 2);
  let loudFrames = 0;
  for (let frame = 0; frame + FRAME_SAMPLES <= samples; frame += FRAME_SAMPLES) {
    let sum = 0;
    for (let i = frame; i < frame + FRAME_SAMPLES; i++) {
      const v = view.getInt16(start + i * 2, true) / 0x8000;
      sum += v * v;
    }
    if (Math.sqrt(sum / FRAME_SAMPLES) > SPEECH_RMS) loudFrames++;
  }
  return (loudFrames * FRAME_SAMPLES) / 16_000;
}

type Args = { path: string };
type Result = { ok: boolean; text?: string; error?: string };

// Turns a dictated clip into text for the chat box. The caller's clip is deleted whatever happens.
export const handler: AppSyncResolverHandler<Args, Result> = async (event) => {
  const caller = event.identity as { sub?: string; username?: string } | null;
  if (!caller?.sub || !caller.username) return { ok: false, error: 'No autenticado' };
  const ownerKey = `${caller.sub}::${caller.username}`;
  const { path } = event.arguments;
  if (!VOICE_PATH.test(path)) return { ok: false, error: 'Audio inválido' };

  let owned = false;
  try {
    const object = await s3.send(new GetObjectCommand({ Bucket: AUDIO_BUCKET, Key: path }));
    // Only the browser of the signed-in user writes under its identity folder, and it tags the clip with the
    // user's sub: a clip from another account (or without the tag) is refused.
    if (object.Metadata?.sub !== caller.sub) return { ok: false, error: 'Audio inválido' };
    owned = true;
    const seconds = ((object.ContentLength ?? 0) - 44) / BYTES_PER_SECOND;
    if (seconds < 1) return { ok: false, error: 'La nota de voz es muy corta. Habla al menos un segundo.' };
    if (seconds > MAX_VOICE_NOTE_SECONDS + 1) return { ok: false, error: `La nota de voz supera los ${MAX_VOICE_NOTE_SECONDS} segundos.` };

    const today = new Date().toISOString().slice(0, 10);
    const { data: todays, errors } = await client.models.VoiceNote.list({
      filter: { owner: { eq: ownerKey }, createdAt: { beginsWith: today } },
      limit: 1000,
    });
    if (errors) {
      console.error('VoiceNote.list failed', JSON.stringify(errors));
      return { ok: false, error: 'No pudimos transcribir la nota de voz' };
    }
    if (todays.length >= MAX_VOICE_NOTES_PER_DAY) {
      return { ok: false, error: `Llegaste al límite de ${MAX_VOICE_NOTES_PER_DAY} notas de voz por día` };
    }
    const wav = await object.Body!.transformToByteArray();
    if (speechSeconds(wav) < MIN_SPEECH_SECONDS) {
      return { ok: false, error: 'No escuchamos voz en la grabación. Inténtalo de nuevo más cerca del micrófono.' };
    }
    await client.models.VoiceNote.create({ owner: ownerKey, seconds: Math.round(seconds) });

    const text = await transcribeWav(bedrock, wav);
    if (!text) return { ok: false, error: 'No escuchamos voz en la grabación. Inténtalo de nuevo más cerca del micrófono.' };
    return { ok: true, text };
  } catch (error) {
    console.error('Voice transcription failed', error);
    return { ok: false, error: 'No pudimos transcribir la nota de voz. Inténtalo de nuevo.' };
  } finally {
    if (owned) await s3.send(new DeleteObjectCommand({ Bucket: AUDIO_BUCKET, Key: path })).catch((error) => console.error('Delete failed', error));
  }
};
