import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Amplify } from 'aws-amplify';
import { generateClient } from 'aws-amplify/data';
import { getAmplifyDataClientConfig } from '@aws-amplify/backend/function/runtime';
import { env } from '$amplify/env/prepare-audio';
import type { Schema } from '../../data/resource';
import { MAX_MEETING_HOURS, manifestKey, partKey } from '../shared/models';
import { FileSegmenter, encodeWav, type Block } from '../shared/segmenter';

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
const s3 = new S3Client();

const FFMPEG = '/opt/bin/ffmpeg';
const SOURCE_FILE = '/tmp/source';
const MAX_DURATION_MS = MAX_MEETING_HOURS * 3_600_000;
// Blocks uploading at once, and how many may wait before ffmpeg is paused so memory stays flat.
const UPLOAD_CONCURRENCY = 8;
const MAX_QUEUED = 32;

type Input = { meetingId: string; identityId: string; bucket: string; sourceKey: string };

/** A problem with the file itself: its message is shown to the user as is (see summarize-meeting's error mode). */
class AudioError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AudioError';
  }
}

export const handler = async ({ meetingId, identityId, bucket, sourceKey }: Input) => {
  await rm(SOURCE_FILE, { force: true });
  const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: sourceKey }));
  await pipeline(object.Body as Readable, createWriteStream(SOURCE_FILE));

  const keys: string[] = [];
  const uploads = new Set<Promise<void>>();
  const queue: Block[] = [];
  let uploadError: unknown = null;

  const ffmpeg = spawn(FFMPEG, [
    '-nostdin', '-hide_banner', '-loglevel', 'error',
    '-i', SOURCE_FILE,
    '-vn', '-sn', '-dn', '-ac', '1', '-ar', '16000', '-f', 's16le', '-acodec', 'pcm_s16le', 'pipe:1',
  ]);

  function pump() {
    while (uploads.size < UPLOAD_CONCURRENCY && queue.length) {
      const block = queue.shift()!;
      const key = partKey(identityId, meetingId, block.startMs);
      keys.push(key);
      const task = s3
        .send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: encodeWav(block.samples), ContentType: 'audio/wav' }))
        .then(
          () => undefined,
          (error) => {
            uploadError ??= error;
          },
        )
        .finally(() => {
          uploads.delete(task);
          pump();
        });
      uploads.add(task);
    }
    if (queue.length < MAX_QUEUED / 2 && ffmpeg.stdout.isPaused()) ffmpeg.stdout.resume();
  }

  let tooLong = false;
  const segmenter = new FileSegmenter((block) => {
    queue.push(block);
    if (queue.length >= MAX_QUEUED) ffmpeg.stdout.pause();
    pump();
  });

  let stderr = '';
  ffmpeg.stderr.on('data', (data: Buffer) => {
    if (stderr.length < 4000) stderr += data.toString();
  });

  // ffmpeg hands over bytes in pieces of any size; a sample split across two pieces waits for the next one.
  let leftover: Buffer | null = null;
  ffmpeg.stdout.on('data', (data: Buffer) => {
    if (tooLong) return;
    const bytes: Buffer = leftover ? Buffer.concat([leftover, data]) : data;
    const even = bytes.length - (bytes.length % 2);
    leftover = even < bytes.length ? bytes.subarray(even) : null;
    // Copied so the samples start at an even offset, as Int16Array requires.
    const samples = new Int16Array(new Uint8Array(bytes.subarray(0, even)).buffer);
    segmenter.push(samples);
    if (segmenter.durationMs > MAX_DURATION_MS) {
      tooLong = true;
      ffmpeg.kill('SIGKILL');
    }
  });

  const exitCode = await new Promise<number | null>((resolve, reject) => {
    ffmpeg.on('error', reject);
    ffmpeg.on('close', resolve);
  });
  await rm(SOURCE_FILE, { force: true });

  if (tooLong) throw new AudioError(`El archivo dura más de ${MAX_MEETING_HOURS} horas, el máximo por reunión.`);
  if (exitCode !== 0 && segmenter.durationMs === 0) {
    console.error('ffmpeg failed', { meetingId, exitCode, stderr });
    throw new AudioError(
      /does not contain any stream|matches no streams/i.test(stderr)
        ? 'El archivo no tiene audio.'
        : 'No pudimos leer el archivo: el formato no es compatible o está dañado.',
    );
  }
  // A file cut short (an interrupted download) still decodes up to the damage: what was read is used.
  if (exitCode !== 0) console.warn('ffmpeg ended with errors after reading audio', { meetingId, exitCode, stderr });

  segmenter.flush();
  while (queue.length || uploads.size) {
    pump();
    await Promise.race(uploads);
  }
  if (uploadError) throw uploadError;
  if (keys.length === 0) throw new AudioError('No se detectó voz en el archivo.');

  keys.sort();
  const manifest = manifestKey(identityId, meetingId);
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: manifest,
      Body: JSON.stringify(keys.map((key) => ({ bucket, key }))),
      ContentType: 'application/json',
    }),
  );
  const durationSec = Math.round(segmenter.durationMs / 1000);
  const { errors } = await client.models.Meeting.update({ id: meetingId, durationSec });
  if (errors) console.error('Meeting.update failed', JSON.stringify(errors));
  console.log(JSON.stringify({ meetingId, durationSec, blocks: keys.length }));
  return { manifestKey: manifest, blocks: keys.length, durationSec };
};
