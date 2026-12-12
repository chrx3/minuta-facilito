import type { AppSyncResolverHandler } from 'aws-lambda';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { Amplify } from 'aws-amplify';
import { generateClient } from 'aws-amplify/data';
import { getAmplifyDataClientConfig } from '@aws-amplify/backend/function/runtime';
import { env } from '$amplify/env/chat-send';
import type { Schema } from '../../data/resource';
import { MAX_CHAT_MESSAGES_PER_DAY } from '../shared/models';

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
  const { data: todays, errors } = await client.models.ChatMessage.list({
    filter: { owner: { eq: ownerKey }, role: { eq: 'USER' }, createdAt: { beginsWith: today } },
    limit: 1000,
  });
  if (errors) {
    console.error('ChatMessage.list failed', JSON.stringify(errors));
    return { ok: false, error: 'No pudimos enviar el mensaje' };
  }
  if (todays.length >= MAX_CHAT_MESSAGES_PER_DAY) {
    return { ok: false, error: `Llegaste al límite de ${MAX_CHAT_MESSAGES_PER_DAY} mensajes por día` };
  }

  await client.models.ChatMessage.create({ owner: ownerKey, conversationId, role: 'USER', content: text, status: 'DONE' });
  const { data: reply } = await client.models.ChatMessage.create({
    owner: ownerKey,
    conversationId,
    role: 'ASSISTANT',
    status: 'PENDING',
    steps: [],
  });
  if (!reply) return { ok: false, error: 'No pudimos enviar el mensaje' };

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
  return { ok: true };
};
