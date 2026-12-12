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

const FRAME_SAMPLES = 480;
const SPEECH_RMS = 0.01;

/** Seconds of 30 ms frames loud enough to be speech, in a 16 kHz 16-bit mono WAV. */
export function speechSeconds(wav: Uint8Array) {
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
