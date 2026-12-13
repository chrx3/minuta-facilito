import type { AppSyncResolverHandler } from 'aws-lambda';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { Amplify } from 'aws-amplify';
import { generateClient } from 'aws-amplify/data';
import { getAmplifyDataClientConfig } from '@aws-amplify/backend/function/runtime';
import { env } from '$amplify/env/chat-send';
import type { Schema } from '../../data/resource';
import { MAX_CHAT_MESSAGES_PER_DAY } from '../shared/models';
import { collect } from '../shared/paging';

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
const lambda = new LambdaClient();
const CHAT_AGENT_FUNCTION = process.env.CHAT_AGENT_FUNCTION!;

type Args = { conversationId: string; text: string; timeZone?: string | null; meetingId?: string | null };
type Result = { ok: boolean; error?: string };

function validTimeZone(timeZone?: string | null) {
  if (!timeZone) return 'UTC';
  try {
    new Intl.DateTimeFormat('es', { timeZone });
    return timeZone;
  } catch {
    return 'UTC';
  }
}

// Stores the question and hands the work to chat-agent asynchronously: an agent turn with several
// tool calls can outlast AppSync's 30 s resolver limit. The answer reaches the client by subscription.
export const handler: AppSyncResolverHandler<Args, Result> = async (event) => {
  const caller = event.identity as { sub?: string; username?: string } | null;
  if (!caller?.sub || !caller.username) return { ok: false, error: 'No autenticado' };
  const ownerKey = `${caller.sub}::${caller.username}`;

  const { conversationId } = event.arguments;
  const text = event.arguments.text.trim();
  if (!/^[\w-]{8,64}$/.test(conversationId)) return { ok: false, error: 'Conversación inválida' };
  if (!text || text.length > 2000) return { ok: false, error: 'El mensaje debe tener entre 1 y 2000 caracteres' };
  // chat-agent checks that the meeting belongs to the caller before using it.
  const meetingId = event.arguments.meetingId ?? undefined;
  if (meetingId !== undefined && !/^[\w-]{1,64}$/.test(meetingId)) return { ok: false, error: 'Reunión inválida' };

  const today = new Date().toISOString().slice(0, 10);
  let sentToday: number;
  try {
    const todays = await collect(
      (nextToken) =>
        client.models.ChatMessage.list({
          filter: { owner: { eq: ownerKey }, role: { eq: 'USER' }, createdAt: { beginsWith: today } },
          limit: 1000,
          nextToken,
          selectionSet: ['id'],
        }),
      MAX_CHAT_MESSAGES_PER_DAY,
    );
    sentToday = todays.length;
  } catch (error) {
    console.error('ChatMessage.list failed', error);
    return { ok: false, error: 'No pudimos enviar el mensaje' };
  }
  if (sentToday >= MAX_CHAT_MESSAGES_PER_DAY) {
    return { ok: false, error: `Llegaste al límite de ${MAX_CHAT_MESSAGES_PER_DAY} mensajes por día` };
  }

  const { data: question } = await client.models.ChatMessage.create({
    owner: ownerKey,
    conversationId,
    role: 'USER',
    content: text,
    status: 'DONE',
  });
  if (!question) return { ok: false, error: 'No pudimos enviar el mensaje' };
  const { data: reply } = await client.models.ChatMessage.create({
    owner: ownerKey,
    conversationId,
    role: 'ASSISTANT',
    status: 'PENDING',
    steps: [],
  });
  if (!reply) return { ok: false, error: 'No pudimos enviar el mensaje' };

  try {
    await lambda.send(
      new InvokeCommand({
        FunctionName: CHAT_AGENT_FUNCTION,
        InvocationType: 'Event',
        Payload: JSON.stringify({
          conversationId,
          replyId: reply.id,
          ownerKey,
          timeZone: validTimeZone(event.arguments.timeZone),
          meetingId,
        }),
      }),
    );
  } catch (error) {
    // Nobody will answer this reply: close it so the conversation is not left waiting.
    console.error('chat-agent invoke failed', error);
    await client.models.ChatMessage.update({
      id: reply.id,
      status: 'ERROR',
      content: 'No pude responder esta vez. Intenta de nuevo en un momento.',
    });
  }
  return { ok: true };
};
