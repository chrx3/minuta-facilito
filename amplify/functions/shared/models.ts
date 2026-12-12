// Bedrock models verified as invocable in this project (us-east-2).
export const TRANSCRIBE_MODEL_ID = 'mistral.voxtral-small-24b-2507';
// Chosen after comparing Nova 2 Lite, Nova Pro, Qwen3 235B, Mistral Large 3 and gpt-oss-120b on the same meeting:
// gpt-oss-120b separated speakers, extracted every task and resolved relative dates correctly.
// (Anthropic models on this account need the Bedrock use case form first.)
export const SUMMARY_MODEL_ID = 'openai.gpt-oss-120b-1:0';

// Recorder contract: the browser uploads 30-second WAV chunks named `{index}-{track}.wav`.
export const CHUNK_SECONDS = 30;
export const MAX_CHUNKS_PER_MEETING = 240; // 60 minutes x 2 tracks
export const MAX_MEETINGS_PER_DAY = 10;

export type Track = 'mic' | 'sys';

export type Segment = { index: number; track: Track; text: string };
export const MAX_CHAT_MESSAGES_PER_DAY = 60;
