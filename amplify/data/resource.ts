import { type ClientSchema, a, defineData } from '@aws-amplify/backend';
import { startProcessing } from '../functions/start-processing/resource';
import { summarizeMeeting } from '../functions/summarize-meeting/resource';
import { issueApiToken } from '../functions/issue-api-token/resource';
import { mcpServer } from '../functions/mcp-server/resource';
import { chatSend } from '../functions/chat-send/resource';
import { chatAgent } from '../functions/chat-agent/resource';
import { transcribeVoice } from '../functions/transcribe-voice/resource';
import { liveTranscribe } from '../functions/live-transcribe/resource';
import { transcribeChunk } from '../functions/transcribe-chunk/resource';
import { speakMeeting } from '../functions/speak-meeting/resource';
import { prepareAudio } from '../functions/prepare-audio/resource';

const schema = a.schema({
  Project: a
    .model({
      name: a.string().required(),
      description: a.string(),
      meetings: a.hasMany('Meeting', 'projectId'),
      tasks: a.hasMany('Task', 'projectId'),
      // Explicit so backend functions (IAM) can write records on behalf of their owner.
      owner: a.string(),
    })
    .authorization((allow) => [allow.owner()]),

  Meeting: a
    .model({
      projectId: a.id().required(),
      project: a.belongsTo('Project', 'projectId'),
      title: a.string().required(),
      status: a.enum(['RECORDING', 'PROCESSING', 'DONE', 'ERROR']),
      startedAt: a.datetime(),
      durationSec: a.integer(),
      summary: a.string(),
      decisions: a.string().array(),
      transcript: a.json(),
      errorMessage: a.string(),
      // Cognito identity folder the owner uploads this meeting's audio to. Set by the owner when creating the
      // meeting, so an upload landing in another user's folder cannot start this meeting's processing.
      identityId: a.string(),
      tasks: a.hasMany('Task', 'meetingId'),
      // Explicit so backend functions (IAM) can write records on behalf of their owner.
      owner: a.string(),
    })
    .authorization((allow) => [allow.owner()]),

  Task: a
    .model({
      projectId: a.id().required(),
      project: a.belongsTo('Project', 'projectId'),
      meetingId: a.id(),
      meeting: a.belongsTo('Meeting', 'meetingId'),
      title: a.string().required(),
      details: a.string(),
      // PROPOSED: suggested by the meeting pipeline or an agent and waiting for review on the meeting page.
      // It is not on the board until the user approves it (moves it to TODO) or discards it (deletes it).
      status: a.enum(['PROPOSED', 'TODO', 'IN_PROGRESS', 'DONE']),
      assignee: a.string(),
      dueDate: a.date(),
      source: a.enum(['MEETING', 'USER', 'AGENT']),
      lastNote: a.string(),
      // Name of the agent that wrote lastNote through the MCP server; empty for notes written by people.
      lastNoteBy: a.string(),
      // Position within its board column (fractional, so a move only rewrites the moved task).
      // Empty for tasks never reordered; the board then orders them by creation time.
      sortOrder: a.float(),
      // Explicit so the pipeline (IAM) can create tasks on behalf of the meeting owner.
      owner: a.string(),
      activity: a.hasMany('Activity', 'taskId'),
    })
    .authorization((allow) => [allow.owner()]),

  Activity: a
    .model({
      taskId: a.id().required(),
      task: a.belongsTo('Task', 'taskId'),
      actorType: a.enum(['USER', 'AGENT', 'SYSTEM']),
      actorName: a.string(),
      action: a.string().required(),
      note: a.string(),
      owner: a.string(),
    })
    .authorization((allow) => [allow.owner()]),

  // Personal tokens for the MCP server. Only the hash is stored; tokens are issued by issueApiToken
  // so a user cannot write a token record pointing at someone else's data.
  ApiToken: a
    .model({
      label: a.string().required(),
      tokenHash: a.string().required(),
      tokenPreview: a.string(),
      ownerKey: a.string().required(),
      lastUsedAt: a.datetime(),
      owner: a.string(),
    })
    .secondaryIndexes((index) => [index('tokenHash')])
    .authorization((allow) => [allow.owner().to(['read', 'delete'])]),

  issueApiToken: a
    .mutation()
    .arguments({ label: a.string().required() })
    .returns(a.customType({ ok: a.boolean().required(), token: a.string(), error: a.string() }))
    .handler(a.handler.function(issueApiToken))
    .authorization((allow) => [allow.authenticated()]),

  // In-app assistant. Messages are written only by the chat functions; the owner reads them live.
  // The owner cannot delete them: the daily limit counts today's messages, and deleting them would reset it.
  ChatMessage: a
    .model({
      conversationId: a.string().required(),
      role: a.enum(['USER', 'ASSISTANT']),
      content: a.string(),
      status: a.enum(['PENDING', 'DONE', 'ERROR']),
      // Tool calls the assistant made, shown while it works ("Buscando en reuniones…").
      steps: a.string().array(),
      owner: a.string(),
    })
    .authorization((allow) => [allow.owner().to(['read'])]),

  sendChatMessage: a
    .mutation()
    // meetingId: the meeting page the user is chatting from, so the agent knows which meeting "esta reunión" is.
    .arguments({ conversationId: a.string().required(), text: a.string().required(), timeZone: a.string(), meetingId: a.id() })
    .returns(a.customType({ ok: a.boolean().required(), error: a.string() }))
    .handler(a.handler.function(chatSend))
    .authorization((allow) => [allow.authenticated()]),

  // One record per dictated voice note, written by transcribeVoice to enforce the daily limit.
  VoiceNote: a
    .model({
      seconds: a.integer(),
      owner: a.string(),
    })
    .authorization((allow) => [allow.owner().to(['read'])]),

  // Transcribes a voice note the browser uploaded to meetings/{identityId}/voice/{uuid}.wav, then deletes it.
  transcribeVoice: a
    .mutation()
    .arguments({ path: a.string().required() })
    .returns(a.customType({ ok: a.boolean().required(), text: a.string(), error: a.string() }))
    .handler(a.handler.function(transcribeVoice))
    .authorization((allow) => [allow.authenticated()]),

  // One audio block of a meeting, transcribed by liveTranscribe as soon as it reaches S3 (id: {meetingId}_{startMs}_{track}).
  // The final pipeline reuses the text instead of calling Voxtral again. Written only by functions; the owner reads it live
  // and deletes it with the meeting.
  TranscriptSegment: a
    .model({
      meetingId: a.id().required(),
      startMs: a.integer().required(),
      track: a.enum(['mic', 'sys']),
      text: a.string(),
      status: a.enum(['PENDING', 'DONE', 'ERROR']),
      // Cognito identity folder the block was uploaded to: a segment is reused only for audio of that same folder.
      identityId: a.string(),
      owner: a.string(),
    })
    .secondaryIndexes((index) => [index('meetingId').sortKeys(['startMs'])])
    .authorization((allow) => [allow.owner().to(['read', 'delete'])]),

  // Reads a finished minuta aloud with Amazon Polly; returns the MP3 as base64.
  speakMeeting: a
    .mutation()
    .arguments({ meetingId: a.id().required() })
    .returns(a.customType({ ok: a.boolean().required(), audio: a.string(), error: a.string() }))
    .handler(a.handler.function(speakMeeting))
    .authorization((allow) => [allow.authenticated()]),

  processMeeting: a
    .mutation()
    // timeZone: where the user is, so relative dates in the minuta ("mañana") count from their day, not from UTC's.
    .arguments({ meetingId: a.id().required(), identityId: a.string().required(), timeZone: a.string() })
    .returns(a.customType({ ok: a.boolean().required(), error: a.string() }))
    .handler(a.handler.function(startProcessing))
    .authorization((allow) => [allow.authenticated()]),
}).authorization((allow) => [
  allow.resource(startProcessing),
  allow.resource(summarizeMeeting),
  allow.resource(issueApiToken),
  allow.resource(mcpServer),
  allow.resource(chatSend),
  allow.resource(chatAgent),
  allow.resource(transcribeVoice),
  allow.resource(liveTranscribe),
  // Saves each block's text as a TranscriptSegment, which the minuta then reads.
  allow.resource(transcribeChunk).to(['query', 'mutate']),
  allow.resource(prepareAudio).to(['mutate']),
  allow.resource(speakMeeting).to(['query']),
]);

export type Schema = ClientSchema<typeof schema>;

export const data = defineData({
  schema,
  authorizationModes: {
    defaultAuthorizationMode: 'userPool',
  },
});
