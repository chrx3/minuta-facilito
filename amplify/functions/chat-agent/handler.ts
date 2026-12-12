import {
  BedrockRuntimeClient,
  ConverseCommand,
  type ContentBlock,
  type Message,
  type ToolInputSchema,
  type ToolResultBlock,
} from '@aws-sdk/client-bedrock-runtime';
import { Amplify } from 'aws-amplify';
import { generateClient } from 'aws-amplify/data';
import { getAmplifyDataClientConfig } from '@aws-amplify/backend/function/runtime';
import { env } from '$amplify/env/chat-agent';
import type { Schema } from '../../data/resource';
import { SUMMARY_MODEL_ID } from '../shared/models';
import { TOOLS, ToolError, callTool, setDataClient, type Principal } from '../shared/agent-tools';

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
setDataClient(client);
const bedrock = new BedrockRuntimeClient();

const AGENT_NAME = 'Asistente';
const MAX_TOOL_ROUNDS = 8;
const HISTORY_MESSAGES = 20;

type Event = { conversationId: string; replyId: string; ownerKey: string; timeZone: string };

const toolConfig = {
  tools: TOOLS.map((tool) => ({
    toolSpec: { name: tool.name, description: tool.description, inputSchema: { json: tool.inputSchema as ToolInputSchema.JsonMember['json'] } },
  })),
};

function stepLabel(name: string, input: Record<string, unknown>) {
  const labels: Record<string, string> = {
    listar_proyectos: 'Revisando tus proyectos',
    listar_reuniones: 'Revisando tus reuniones',
    ver_reunion: 'Leyendo una reunión',
    buscar_en_reuniones: `Buscando «${input.consulta ?? ''}» en tus reuniones`,
    listar_tareas: 'Revisando tus tareas',
    ver_tarea: 'Leyendo una tarea',
    crear_tarea: `Creando la tarea «${input.titulo ?? ''}»`,
    actualizar_tarea: 'Actualizando una tarea',
    comentar_tarea: 'Dejando una nota en una tarea',
  };
  return labels[name] ?? name;
}

function systemPrompt(timeZone: string) {
  const now = new Date();
  const today = new Intl.DateTimeFormat('es', { timeZone, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }).format(now);
  const isoToday = new Intl.DateTimeFormat('en-CA', { timeZone }).format(now);
  return `Eres el asistente de Minuta Facilito. El usuario graba sus reuniones; de cada una quedan un resumen, decisiones, la transcripción y tareas en su tablero, organizadas por proyecto.
Hoy es ${today} (${isoToday}).
- Responde en español, breve y directo. Usa listas y **negritas** cuando ayuden; no uses tablas ni encabezados.
- Usa las herramientas para responder con datos reales; nunca inventes reuniones, tareas, personas ni fechas.
- Para buscar qué se dijo sobre un tema usa buscar_en_reuniones; para ids usa listar_proyectos o listar_tareas.
- Antes de crear, mover o cambiar tareas, asegúrate de que el usuario lo pidió. Al hacerlo deja una nota breve: el usuario la ve en su tablero.
- Convierte fechas relativas ("el viernes") a AAAA-MM-DD según la fecha de hoy.
- No muestres ids salvo que el usuario los pida.`;
}

async function loadHistory(event: Event): Promise<Message[]> {
  const items: Schema['ChatMessage']['type'][] = [];
  let nextToken: string | null = null;
  do {
    const page: Awaited<ReturnType<typeof client.models.ChatMessage.list>> = await client.models.ChatMessage.list({
      filter: { owner: { eq: event.ownerKey }, conversationId: { eq: event.conversationId } },
      limit: 1000,
      nextToken,
    });
    items.push(...page.data);
    nextToken = page.nextToken ?? null;
  } while (nextToken);

  const turns = items
    .filter((m) => m.id !== event.replyId && m.status === 'DONE' && m.content)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .slice(-HISTORY_MESSAGES);

  // Converse needs alternating roles starting with the user.
  const messages: Message[] = [];
  for (const turn of turns) {
    const role = turn.role === 'ASSISTANT' ? 'assistant' : 'user';
    const last = messages[messages.length - 1];
    if (last?.role === role) last.content!.push({ text: turn.content! });
    else if (messages.length > 0 || role === 'user') messages.push({ role, content: [{ text: turn.content! }] });
  }
  return messages;
}

export const handler = async (event: Event) => {
  const principal: Principal = { ownerKey: event.ownerKey, agentName: AGENT_NAME };
  const steps: string[] = [];
  try {
    const messages = await loadHistory(event);
    if (messages[messages.length - 1]?.role !== 'user') throw new Error('No user message to answer');

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const response = await bedrock.send(
        new ConverseCommand({
          modelId: SUMMARY_MODEL_ID,
          system: [{ text: systemPrompt(event.timeZone) }],
          messages,
          toolConfig,
          inferenceConfig: { maxTokens: 4000, temperature: 0.2 },
          additionalModelRequestFields: { reasoning_effort: 'medium' },
        }),
      );
      const content: ContentBlock[] = response.output?.message?.content ?? [];
      const toolUses = content.flatMap((block) => (block.toolUse ? [block.toolUse] : []));

      if (response.stopReason !== 'tool_use' || toolUses.length === 0) {
        const answer = content.flatMap((block) => (block.text ? [block.text] : [])).join('\n').trim();
        await client.models.ChatMessage.update({
          id: event.replyId,
          status: 'DONE',
          content: answer || 'No tengo una respuesta para eso.',
          steps,
        });
        return { ok: true };
      }

      messages.push({ role: 'assistant', content });
      const results: ContentBlock[] = [];
      for (const toolUse of toolUses) {
        const input = (toolUse.input ?? {}) as Record<string, unknown>;
        steps.push(stepLabel(toolUse.name!, input));
        await client.models.ChatMessage.update({ id: event.replyId, steps });
        let toolResult: ToolResultBlock;
        try {
          const result = await callTool(toolUse.name!, input, principal);
          toolResult = { toolUseId: toolUse.toolUseId, content: [{ text: JSON.stringify(result) }] };
        } catch (error) {
          const message = error instanceof ToolError ? error.message : 'Error interno al ejecutar la herramienta';
          if (!(error instanceof ToolError)) console.error('Tool failed', toolUse.name, error);
          toolResult = { toolUseId: toolUse.toolUseId, content: [{ text: message }], status: 'error' };
        }
        results.push({ toolResult });
      }
      messages.push({ role: 'user', content: results });
    }
    throw new Error('Too many tool rounds');
  } catch (error) {
    console.error('Chat turn failed', error);
    await client.models.ChatMessage.update({
      id: event.replyId,
      status: 'ERROR',
      content: 'No pude responder esta vez. Intenta de nuevo en un momento.',
      steps,
    });
    return { ok: false };
  }
};
