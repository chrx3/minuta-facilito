import { BedrockRuntimeClient, InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import { TRANSCRIBE_MODEL_ID } from './models';

const SILENCE = '[silencio]';
const PROMPT =
  'Transcribe literalmente este audio en español. Devuelve solo la transcripción, sin comentarios. ' +
  `Si no hay voz humana, responde exactamente: ${SILENCE}`;

/** Transcribes a 16 kHz mono WAV with Voxtral. Returns an empty string when the clip has no speech. */
export async function transcribeWav(bedrock: BedrockRuntimeClient, wav: Uint8Array) {
  const response = await bedrock.send(
    new InvokeModelCommand({
      modelId: TRANSCRIBE_MODEL_ID,
      contentType: 'application/json',
      body: JSON.stringify({
        messages: [
          {
            role: 'user',
            content: [
              { type: 'input_audio', input_audio: { data: Buffer.from(wav).toString('base64'), format: 'wav' } },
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
  return text === SILENCE ? '' : text;
}
