import { createHash } from 'node:crypto';
import type { AppSyncResolverHandler } from 'aws-lambda';
import { GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { PollyClient, SynthesizeSpeechCommand } from '@aws-sdk/client-polly';
import { Amplify } from 'aws-amplify';
import { generateClient } from 'aws-amplify/data';
import { getAmplifyDataClientConfig } from '@aws-amplify/backend/function/runtime';
import { env } from '$amplify/env/speak-meeting';
import type { Schema } from '../../data/resource';
import { collect } from '../shared/paging';

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
const s3 = new S3Client();
const polly = new PollyClient();
const AUDIO_BUCKET = process.env.AUDIO_BUCKET!;

// The project's Region (us-east-2) only offers Polly's standard engine; Mia is its Latin American Spanish voice.
// Polly bills by character, and a request takes at most 3000 of them.
const VOICE = { VoiceId: 'Mia', LanguageCode: 'es-MX', Engine: 'standard' } as const;
const MAX_CHARS = 2900;
const MAX_TASKS = 12;

type Args = { meetingId: string };
type Result = { ok: boolean; audio?: string; error?: string };

function spokenDate(date: string) {
  return new Intl.DateTimeFormat('es', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
}

const STATUS: Record<string, string> = { PROPOSED: 'propuesta', TODO: 'pendiente', IN_PROGRESS: 'en progreso', DONE: 'hecha' };

/** What is read aloud: the minuta as written, never text sent by the caller. */
function script(
  meeting: { title: string; summary: string | null; decisions: (string | null)[] | null },
  tasks: { title: string; assignee: string | null; dueDate: string | null; status: string | null }[],
) {
  const parts = [`Minuta de la reunión: ${meeting.title}.`];
  if (meeting.summary) parts.push(`Resumen. ${meeting.summary}`);
  const decisions = (meeting.decisions ?? []).filter((d): d is string => Boolean(d));
  if (decisions.length) parts.push(`Decisiones. ${decisions.map((d, i) => `${i + 1}. ${d}`).join(' ')}`);
  if (tasks.length) {
    const lines = tasks.slice(0, MAX_TASKS).map((t) => {
      const who = t.assignee ? `, a cargo de ${t.assignee}` : '';
      const when = t.dueDate ? `, para el ${spokenDate(t.dueDate)}` : '';
      const state = t.status ? ` (${STATUS[t.status] ?? t.status})` : '';
      return `${t.title}${who}${when}${state}.`;
    });
    const more = tasks.length > MAX_TASKS ? ` Y ${tasks.length - MAX_TASKS} tareas más en la aplicación.` : '';
    parts.push(`Tareas. ${lines.join(' ')}${more}`);
  }
  const text = parts.join('\n\n');
  return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS - 40).replace(/\s+\S*$/, '')}. El resto está en la aplicación.` : text;
}

/**
 * Reads the minuta of one of the caller's meetings aloud with Amazon Polly and returns the MP3 (base64).
 * Each distinct text is synthesized once and kept in S3, so listening again costs nothing.
 */
export const handler: AppSyncResolverHandler<Args, Result> = async (event) => {
  const caller = event.identity as { sub?: string; username?: string } | null;
  if (!caller?.sub || !caller.username) return { ok: false, error: 'No autenticado' };
  const storedOwner = `${caller.sub}::${caller.username}`;

  const { data: meeting } = await client.models.Meeting.get(
    { id: event.arguments.meetingId },
    { selectionSet: ['id', 'owner', 'status', 'title', 'summary', 'decisions'] },
  );
  if (!meeting || (meeting.owner !== caller.sub && meeting.owner !== storedOwner)) return { ok: false, error: 'Reunión no encontrada' };
  if (meeting.status !== 'DONE') return { ok: false, error: 'La minuta todavía no está lista' };

  const tasks = await collect((nextToken) =>
    client.models.Task.list({
      filter: { meetingId: { eq: meeting.id } },
      selectionSet: ['title', 'assignee', 'dueDate', 'status', 'owner'],
      nextToken,
    }),
  );
  const text = script(meeting, tasks.filter((t) => t.owner === meeting.owner));

  const hash = createHash('sha256').update(`${VOICE.VoiceId}\n${text}`).digest('hex').slice(0, 24);
  const key = `tts/${caller.sub}/${meeting.id}/${hash}.mp3`;
  try {
    const cached = await s3.send(new GetObjectCommand({ Bucket: AUDIO_BUCKET, Key: key }));
    return { ok: true, audio: Buffer.from(await cached.Body!.transformToByteArray()).toString('base64') };
  } catch (error) {
    if (!(error instanceof NoSuchKey)) console.error('TTS cache read failed', error);
  }

  try {
    const speech = await polly.send(new SynthesizeSpeechCommand({ ...VOICE, Text: text, OutputFormat: 'mp3' }));
    const audio = Buffer.from(await speech.AudioStream!.transformToByteArray());
    await s3.send(new PutObjectCommand({ Bucket: AUDIO_BUCKET, Key: key, Body: audio, ContentType: 'audio/mpeg' }));
    return { ok: true, audio: audio.toString('base64') };
  } catch (error) {
    console.error('Polly failed', error);
    return { ok: false, error: 'No se pudo generar el audio. Intenta de nuevo.' };
  }
};
