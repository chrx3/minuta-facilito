// Bedrock models verified as invocable in this project (us-east-2).
export const TRANSCRIBE_MODEL_ID = 'mistral.voxtral-small-24b-2507';
export const SUMMARY_MODEL_ID = 'us.anthropic.claude-sonnet-4-6';

// Recorder contract: the browser uploads 30-second WAV chunks named `{index}-{track}.wav`.
export const CHUNK_SECONDS = 30;
export const MAX_CHUNKS_PER_MEETING = 240; // 60 minutes x 2 tracks
export const MAX_MEETINGS_PER_DAY = 10;

export type Track = 'mic' | 'sys';

export type Segment = { index: number; track: Track; text: string };
