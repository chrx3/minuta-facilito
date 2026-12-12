import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { BedrockRuntimeClient, InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import { TRANSCRIBE_MODEL_ID, type Segment, type Track } from '../shared/models';

const s3 = new S3Client();
const bedrock = new BedrockRuntimeClient();

const SILENCE = '[silencio]';
const PROMPT =
  'Transcribe literalmente este audio en español. Devuelve solo la transcripción, sin comentarios. ' +
  `Si no hay voz humana, responde exactamente: ${SILENCE}`;

type Input = { bucket: string; key: string };

export const handler = async ({ bucket, key }: Input): Promise<Segment> => {
  const match = key.match(/\/(\d+)-(mic|sys)\.wav$/);
  if (!match) throw new Error(`Unexpected chunk key: ${key}`);
  const startMs = Number(match[1]);
  const track = match[2] as Track;

  const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const audio = Buffer.from(await object.Body!.transformToByteArray()).toString('base64');

  const response = await bedrock.send(
    new InvokeModelCommand({
      modelId: TRANSCRIBE_MODEL_ID,
      contentType: 'application/json',
      body: JSON.stringify({
        messages: [
          {
            role: 'user',
            content: [
              { type: 'input_audio', input_audio: { data: audio, format: 'wav' } },
              { type: 'text', text: PROMPT },
            ],
          },
        ],
        max_tokens: 1200,
        temperature: 0,
      }),
    }),
  );
  const body = JSON.parse(new TextDecoder().decode(response.body));
  const text = String(body.choices?.[0]?.message?.content ?? '').trim();

  return { startMs, track, text: text === SILENCE ? '' : text };
};
