import { BedrockRuntimeClient, ConverseCommand, type ToolInputSchema } from '@aws-sdk/client-bedrock-runtime';
import { Amplify } from 'aws-amplify';
import { generateClient } from 'aws-amplify/data';
import { getAmplifyDataClientConfig } from '@aws-amplify/backend/function/runtime';
import { env } from '$amplify/env/summarize-meeting';
import type { Schema } from '../../data/resource';
import { SUMMARY_MODEL_ID, type Segment } from '../shared/models';

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
const bedrock = new BedrockRuntimeClient();

type Input =
  | { mode?: 'summarize'; meetingId: string; owner: string; meetingDate: string; segments: Segment[] }
  | { mode: 'error'; meetingId: string; error?: unknown };

type Minuta = {
  title: string;
  summary: string;
  decisions: string[];
  speakers: { label: string; probableName: string | null }[];
  transcript: { time: string; speaker: string; text: string }[];
  tasks: { title: string; details?: string; assignee?: string | null; dueDate?: string | null }[];
};

const TOOL_NAME = 'guardar_minuta';
// Field order matters: models fill tasks and decisions more reliably when they come before the long transcript.
const MINUTA_SCHEMA = {
  type: 'object',
  required: ['title', 'summary', 'decisions', 'tasks', 'speakers', 'transcript'],
  properties: {
    title: { type: 'string', description: 'Título breve de la reunión (máx. 8 palabras)' },
    summary: { type: 'string', description: 'Resumen de 3 a 6 frases' },
    decisions: { type: 'array', items: { type: 'string' }, description: 'Decisiones tomadas' },
    tasks: {
      type: 'array',
      items: {
        type: 'object',
        required: ['title', 'assignee', 'dueDate'],
        properties: {
          title: { type: 'string', description: 'Acción concreta, empieza con un verbo' },
          details: { type: 'string' },
          assignee: { type: ['string', 'null'], description: '"Yo" si la asumió quien graba, o el nombre de la persona' },
          dueDate: { type: ['string', 'null'], description: 'Fecha límite YYYY-MM-DD si se mencionó' },
        },
      },
    },
    speakers: {
      type: 'array',
      items: {
        type: 'object',
        required: ['label', 'probableName'],
        properties: { label: { type: 'string' }, probableName: { type: ['string', 'null'] } },
      },
    },
    transcript: {
      type: 'array',
      description: 'Transcripción limpia, un turno por elemento',
      items: {
        type: 'object',
        required: ['time', 'speaker', 'text'],
        properties: { time: { type: 'string' }, speaker: { type: 'string' }, text: { type: 'string' } },
      },
    },
  },
};

function formatTime(seconds: number) {
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

function buildRawTranscript(segments: Segment[]) {
  return [...segments]
    .filter((s) => s.text)
    .sort((a, b) => a.startMs - b.startMs || a.track.localeCompare(b.track))
    .map((s) => `[${formatTime(Math.floor(s.startMs / 1000))}] ${s.track === 'mic' ? 'Yo' : 'Ellos'}: ${s.text}`)
    .join('\n');
}

const SYSTEM_PROMPT = `Eres un asistente que redacta minutas de reuniones de trabajo en español.
Recibes una transcripción automática en orden cronológico: cada línea es un bloque de habla de una pista, con la hora
en que empezó. Las pistas son:
- "Yo": el micrófono de quien grabó la reunión.
- "Ellos": el audio de los demás participantes, mezclado. Un bloque "Ellos" puede incluir a varias personas.
Instrucciones:
- Hablantes: las líneas "Yo:" son siempre de "Yo". Las líneas "Ellos:" NUNCA son de "Yo": pertenecen a otras personas.
  Dentro de "Ellos", separa a las personas por el contexto (quién nombra a quién, quién responde, quién se presenta)
  y etiquétalas "Persona 1", "Persona 2"... En speakers incluye cada etiqueta usada con su nombre probable o null.
  Ejemplo: si alguien dice "Juan, ¿cómo vas?" y luego otra frase responde "Hola Ana…", quien pregunta es Ana y quien responde es Juan.
  Usa todos los nombres que aparezcan en la reunión, también en saludos y agradecimientos ("Gracias, Marcos"), para
  ponerle nombre a cada persona; deja una etiqueta sin nombre solo si nadie la nombra.
- Ordena la transcripción como un diálogo coherente, un turno por cambio de hablante. Corrige errores evidentes de
  transcripción sin inventar contenido.
- Si un fragmento no tiene relación con la conversación (parece una alucinación del transcriptor), omítelo.
- Tareas: cada compromiso concreto es una tarea, aunque sea informal ("lo dejo listo el miércoles", "puedo revisarlo
  mañana", "yo preparo el informe"). El responsable es quien se comprometió (su nombre probable, o "Yo").
  Convierte fechas relativas en fechas absolutas YYYY-MM-DD usando la fecha de la reunión.
- Decisiones: acuerdos del grupo ("decidimos…", "quedamos en…"), no tareas individuales.
- No inventes decisiones, tareas ni responsables que no estén en la transcripción.`;

export const handler = async (input: Input) => {
  if (input.mode === 'error') {
    console.error('Pipeline failed', { meetingId: input.meetingId, error: input.error });
    await client.models.Meeting.update({
      id: input.meetingId,
      status: 'ERROR',
      errorMessage: 'No pudimos procesar la reunión. Intenta grabarla de nuevo.',
    });
    return { ok: false };
  }

  const { meetingId, owner, meetingDate, segments } = input;
  const raw = buildRawTranscript(segments);
  if (!raw) {
    await client.models.Meeting.update({ id: meetingId, status: 'ERROR', errorMessage: 'No se detectó voz en la grabación.' });
    return { ok: false };
  }

  const { data: meeting } = await client.models.Meeting.get({ id: meetingId });
  if (!meeting) throw new Error(`Meeting ${meetingId} not found`);

  const weekday = new Date(`${meetingDate}T12:00:00Z`).toLocaleDateString('es', { weekday: 'long', timeZone: 'UTC' });
  const hasMic = segments.some((s) => s.track === 'mic' && s.text);
  const hasSys = segments.some((s) => s.track === 'sys' && s.text);
  // Without "Ellos" (a phone in an in-person meeting), every voice is on the microphone: told that "Yo" lines are
  // always "Yo", the model reasons in circles until it runs out of tokens without returning the minuta.
  const trackNote = !hasMic
    ? '\nEsta reunión no tiene pista "Yo" (es un archivo subido o solo audio del sistema): no uses "Yo" como hablante ni como responsable.'
    : !hasSys
      ? '\nEsta reunión no tiene pista "Ellos": un solo micrófono (por ejemplo, un teléfono en una reunión presencial) pudo captar a todas las personas. ' +
        'Una línea "Yo:" puede incluir varias voces: sepáralas por el contexto como harías con "Ellos". "Yo" es quien grabó: quien dirige ' +
        'la reunión y a quien los demás responden o agradecen por su nombre si se menciona; las demás personas son "Persona 1", "Persona 2"…'
      : '';

  const response = await bedrock.send(
    new ConverseCommand({
      modelId: SUMMARY_MODEL_ID,
      system: [{ text: SYSTEM_PROMPT }],
      messages: [
        {
          role: 'user',
          content: [{ text: `Fecha de la reunión: ${weekday} ${meetingDate}${trackNote}\n\nTranscripción:\n${raw}` }],
        },
      ],
      // Reasoning shares this budget with the minuta; long or ambiguous meetings used close to 8000.
      inferenceConfig: { maxTokens: 16000, temperature: 0 },
      additionalModelRequestFields: { reasoning_effort: 'high' },
      toolConfig: {
        tools: [
          {
            toolSpec: {
              name: TOOL_NAME,
              description: 'Guarda la minuta estructurada de la reunión',
              inputSchema: { json: MINUTA_SCHEMA } as ToolInputSchema,
            },
          },
        ],
        toolChoice: { tool: { name: TOOL_NAME } },
      },
    }),
  );
  const toolUse = response.output?.message?.content?.find((c) => c.toolUse)?.toolUse;
  if (!toolUse) throw new Error(`The model did not return a minuta (stop reason: ${response.stopReason})`);
  const minuta = toolUse.input as unknown as Minuta;
  console.log('Minuta generated', { meetingId, tasks: minuta.tasks?.length ?? 0, decisions: minuta.decisions?.length ?? 0 });

  await client.models.Meeting.update({
    id: meetingId,
    status: 'DONE',
    title: meeting.title || minuta.title,
    summary: minuta.summary,
    decisions: minuta.decisions,
    transcript: JSON.stringify({ speakers: minuta.speakers, turns: minuta.transcript }),
  });

  // Tasks are only proposed: the user reviews them on the meeting page before they reach the board.
  for (const task of minuta.tasks ?? []) {
    const { errors } = await client.models.Task.create({
      owner,
      projectId: meeting.projectId,
      meetingId,
      title: task.title,
      details: task.details,
      assignee: task.assignee ?? undefined,
      dueDate: task.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(task.dueDate) ? task.dueDate : undefined,
      status: 'PROPOSED',
      source: 'MEETING',
    });
    if (errors) console.error('Task.create failed', JSON.stringify(errors));
  }
  return { ok: true, tasks: minuta.tasks?.length ?? 0 };
};
