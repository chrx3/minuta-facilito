// Bedrock models verified as invocable in this project (us-east-2).
export const TRANSCRIBE_MODEL_ID = 'mistral.voxtral-small-24b-2507';
// Chosen after comparing Nova 2 Lite, Nova Pro, Qwen3 235B, Mistral Large 3 and gpt-oss-120b on the same meeting:
// gpt-oss-120b separated speakers, extracted every task and resolved relative dates correctly.
// (Anthropic models on this account need the Bedrock use case form first.)
export const SUMMARY_MODEL_ID = 'openai.gpt-oss-120b-1:0';

// Recorder contract: the browser uploads each track as blocks of speech (cut at pauses, at most 30 s,
// closed when the other track speaks) named `{startMs}-{track}.wav`, startMs being the block's offset
// in the recording, so sorting by startMs restores the order of "Yo" and "Ellos".
// Kept low enough for the chunk list and transcripts to fit Step Functions' 256 KB state payload.
export const MAX_CHUNKS_PER_MEETING = 800;
// TEMPORARY: raised from 10 while we test before the hackathon delivery; restore to 10 afterwards.
export const MAX_MEETINGS_PER_DAY = 1000;

export type Track = 'mic' | 'sys';

export type Segment = { startMs: number; track: Track; text: string };
export const MAX_CHAT_MESSAGES_PER_DAY = 60;

// Voice dictation to the assistant: one clip per question, transcribed with TRANSCRIBE_MODEL_ID.
export const MAX_VOICE_NOTES_PER_DAY = 40;
export const MAX_VOICE_NOTE_SECONDS = 60;
