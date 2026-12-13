# Arquitectura de Minuta Facilito

Este documento describe cómo viaja una reunión desde el micrófono hasta el tablero, y por qué cada pieza está donde está. Todo el backend se define en código con Amplify Gen 2 + CDK (`amplify/backend.ts`) y corre en la Región `us-east-2`.

Estado de las piezas:

- **Implementado:** grabación en el navegador (segmentación de audio por turnos de voz), subida a S3, mutación `processMeeting`, pipeline de Step Functions (transcripción en paralelo + minuta), datos en AppSync/DynamoDB, tablero en tiempo real con arrastre y orden dentro de cada columna, servidor MCP (Lambda `mcp-server` detrás de una API Gateway HTTP API, con tokens personales emitidos por `issue-api-token`) y **Asistente dentro de la web** (vista «Asistente»: mutación `sendChatMessage` → Lambda `chat-send` → Lambda `chat-agent` con Bedrock, reutilizando las mismas 10 herramientas del MCP desde `shared/agent-tools.ts`), **transcripción casi en vivo** (S3 → EventBridge → Lambda `live-transcribe` → `TranscriptSegment`, reutilizado por el pipeline), **modo móvil** de la grabadora, **página de reunión** (reproductor de la grabación con transcripción sincronizada, revisión de tareas propuestas y agente de la reunión) y **dictado por voz** al Asistente (mutación `transcribeVoice` → Lambda `transcribe-voice` con Voxtral).

La interfaz web usa React + Vite con `motion` (animaciones y transiciones de vista), `@dnd-kit` para arrastrar y ordenar tarjetas (mouse, tacto y teclado), íconos `lucide-react` y tokens de diseño (casi todos en OKLCH) en `src/styles/*.css` (modo oscuro según `prefers-color-scheme`, respeto a «reducir movimiento»). El botón fijo «Grabar reunión» de la barra superior abre la vista de grabar (`RecordView`) con selector o creación de proyecto. La ruta vive en el hash de la URL (`App.tsx`: `#/board`, `#/projects`, `#/projects/{id}`, `#/projects/{id}/meetings/{id}`, `#/chat`, `#/agents`, `#/record`), así que atrás y adelante del navegador funcionan. La grabación vive fuera de las pantallas (`src/lib/recording.ts`): sigue al navegar, `RecordingBar` la muestra en toda la app («Ver en vivo», «Terminar») y `beforeunload` avisa si intentas cerrar la pestaña.

## Diagrama de secuencia del pipeline

```mermaid
sequenceDiagram
    autonumber
    actor U as Persona usuaria
    participant NAV as Navegador (React)
    participant S3 as Amazon S3
    participant AS as AWS AppSync + DynamoDB<br/>(Amplify Data)
    participant START as Lambda<br/>start-processing
    participant SFN as AWS Step Functions
    participant LIVE as Lambda<br/>live-transcribe
    participant TRANS as Lambda transcribe-chunk<br/>(xN, Map en paralelo)
    participant BED1 as Amazon Bedrock<br/>Mistral Voxtral Small
    participant SUM as Lambda<br/>summarize-meeting
    participant BED2 as Amazon Bedrock<br/>gpt-oss-120b

    U->>NAV: Inicia la grabación (Yo y, si aplica, Ellos)
    NAV->>AS: Crea Meeting en estado RECORDING
    loop Mientras se graba, por turnos de voz
        NAV->>NAV: SpeechSegmenter corta por energía<br/>(tras ~0,4 s de silencio) y TurnMerger junta<br/>la misma pista en bloques de hasta 30 s.<br/>El bloque se cierra cuando habla la otra pista
        NAV->>NAV: Codifica WAV 16 kHz mono<br/>(descarta silencio por RMS)
        NAV->>S3: uploadData meetings/{identityId}/{meetingId}/{startMs}-{mic|sys}.wav
        S3-)LIVE: EventBridge «Object Created»<br/>(solo *-mic.wav / *-sys.wav)
        LIVE->>AS: TranscriptSegment PENDING
        LIVE->>BED1: Transcribe el bloque
        LIVE->>AS: TranscriptSegment DONE (texto)
        AS-->>NAV: Suscripción: el turno aparece en «En vivo»
    end
    U->>NAV: Termina la reunión
    NAV->>NAV: Espera a que terminen las subidas en curso
    NAV->>AS: update Meeting.durationSec
    NAV->>AS: mutations.processMeeting(meetingId, identityId)
    AS->>START: Invoca el resolver de la mutación
    START->>AS: Lee la reunión y verifica dueño y estado<br/>(RECORDING, o un reintento tras ERROR)
    Note over START: Límites: 50 reuniones procesadas/día<br/>y máx. 800 bloques por reunión<br/>(60 min, la grabadora se detiene sola)
    START->>S3: Lista meetings/{identityId}/{meetingId}/
    START->>SFN: StartExecution(meetingId, owner, meetingDate, chunks)
    START->>AS: Marca Meeting como PROCESSING
    SFN->>TRANS: Map: invoca transcribe-chunk por cada tramo<br/>(maxConcurrency 8, reintentos x3)
    loop Por cada bloque
        TRANS->>AS: Busca el TranscriptSegment del bloque
        alt Ya transcrito en vivo (DONE)
            AS-->>TRANS: Texto (sin llamar a Voxtral)
        else Falta o falló
            TRANS->>S3: GetObject del WAV
            TRANS->>BED1: InvokeModel con audio en base64<br/>(prompt: transcribe literal, solo el texto)
            BED1-->>TRANS: Texto del bloque (o [silencio] -> vacío)
        end
        TRANS-->>SFN: Segment { startMs, track, text }
    end
    SFN->>SUM: Invoca summarize-meeting con los segmentos<br/>(reintentos x2)
    SUM->>BED2: Converse con la transcripción ordenada<br/>+ herramienta forzada guardar_minuta
    BED2-->>SUM: Minuta estructurada (resumen, decisiones,<br/>tareas, hablantes, transcripción limpia)
    Note over SUM,BED2: Reunión larga o sin minuta completa:<br/>segunda llamada que pide solo título,<br/>resumen, decisiones y tareas
    SUM->>AS: Actualiza Meeting a DONE<br/>(summary, decisions, transcript)
    SUM->>AS: Crea cada Task como propuesta<br/>(PROPOSED, source=MEETING)
    Note over AS,SFN: Si algo falla, el estado Catch marca<br/>la reunión como ERROR con mensaje claro
    AS-->>NAV: Suscripciones en tiempo real<br/>(Meeting y Task)
    NAV-->>U: Muestra la minuta y las tareas propuestas<br/>(sin recargar la página)
```

Pasos clave, con referencia al código:

1. **Grabación y segmentación por turnos (`src/lib/audio.ts`, `src/lib/recording.ts`, `RecorderPanel.tsx`).** El navegador captura dos flujos independientes con un `AudioWorklet`: el micrófono («Yo», `mic`) y «Ellos» (`sys`), que puede venir de compartir pestaña/pantalla con audio (`getDisplayMedia`, Chrome/Edge) o de una **entrada de audio elegida** por la persona — típicamente un dispositivo virtual como BlackHole (Mac) o VB-Cable (Windows) al que se envía el audio de la reunión; la UI lista las entradas y marca las virtuales. Cada flujo pasa por un `SpeechSegmenter` que trabaja con frames de 30 ms: detecta habla por energía (RMS > 0,01), conserva ~0,25 s de pre-roll, corta tras 0,4 s de silencio (si el segmento ya dura ≥ 2 s), descarta lo que tenga menos de 0,4 s de habla real y corta a los 30 s como máximo. Después, un `TurnMerger` junta intervenciones seguidas de la misma pista (con 0,3 s de relleno entre ellas) en bloques de hasta 30 s, y **cierra el bloque de una pista en cuanto habla la otra**. El resultado se codifica a mano como WAV PCM de 16 kHz mono. Si el RMS del bloque está bajo el umbral de silencio (0,004), **no se sube**: no pagas transcripción por aire. Un archivo subido sigue el mismo camino (`fileToChunks` decodifica, segmenta y fusiona como pista `sys`, y rechaza archivos de más de 60 minutos).
2. **Subida mientras grabas.** Cada bloque se sube a S3 con `uploadData` a `meetings/{identityId}/{meetingId}/{startMs}-{mic|sys}.wav` (`startMs` con padding de 9 dígitos; es el desplazamiento del bloque en la grabación). Al terminar, la UI espera a que concluyan las subidas en curso antes de disparar el proceso. La grabadora se detiene sola a los 60 minutos (`MAX_MINUTES`).
3. **Transcripción en vivo (`live-transcribe/handler.ts`).** El bucket publica sus eventos en EventBridge y una regla del stack de data envía los «Object Created» cuyas claves terminan en `-mic.wav` o `-sys.wav` a esta Lambda (las notas de voz no coinciden y ni siquiera la invocan). La Lambda valida la clave (`shared/models.ts → parseChunkKey`), lee la reunión (solo sigue si está `RECORDING` o `PROCESSING`), lista los segmentos de la reunión por su índice (`meetingId` + `startMs`) para respetar `MAX_CHUNKS_PER_MEETING` y comprobar que el bloque viene de la misma carpeta de identidad que los anteriores, y crea el `TranscriptSegment` con id determinista `{meetingId}_{startMs}_{track}` en `PENDING`. Ese `create` es condicional: si S3/EventBridge entrega el evento dos veces, la segunda invocación encuentra el segmento y termina. Después descarga el WAV, aplica el mismo resguardo que las notas de voz (`speechSeconds`; aquí el mínimo es 0,4 s de voz y en las notas 0,5 s: si no llega, el segmento queda `DONE` sin texto en vez de dejar que Voxtral invente) y guarda el texto (`DONE`) o `ERROR`. Un error nunca rompe nada: la UI no muestra ese bloque y el pipeline lo vuelve a transcribir. `useLiveSegments` (en `RecorderPanel` y `MeetingView`) observa los segmentos por `observeQuery`, `liveTurns` (en `useLiveSegments.ts`) los ordena por `startMs` y `LiveTranscript` los muestra.
4. **Arranque (`start-processing/handler.ts`).** La mutación `processMeeting` llega a esta Lambda, que valida: llamante autenticado (`sub` de Cognito), formato de `identityId`, que la reunión sea del llamante (su `owner` es el `sub` o `<sub>::<username>`), estado `RECORDING` —o un reintento: `ERROR`, o `PROCESSING` desde hace más de 20 minutos; si ya está `PROCESSING` responde `ok` sin hacer nada—, límite de 50 reuniones procesadas por día (contadas recorriendo todas las páginas del listado, con `shared/paging.ts`) y máximo de 800 bloques (`MAX_CHUNKS_PER_MEETING`, en `shared/models.ts`). Después lista el prefijo en S3 (solo claves `{startMs}-{mic|sys}.wav`; si no hay ninguna, marca la reunión `ERROR` con «No se grabó audio con voz en esta reunión.»), arranca la máquina de estados con la lista de objetos y marca la reunión `PROCESSING`. El nombre de la ejecución sale del id de la reunión: Step Functions responde igual a un segundo arranque con el mismo nombre mientras la ejecución corre, así que un doble clic en «Terminar» arranca el pipeline una sola vez, y los nombres de reintento (`-retry-1` a `-retry-3`) sirven de contador: máximo 3 reintentos por reunión, sin guardar nada extra.
5. **Transcripción (`transcribe-chunk/handler.ts`).** Step Functions recorre la lista con un estado `Map` de concurrencia máxima 8 y llama a esta Lambda por bloque, con hasta 3 reintentos y backoff exponencial. Primero busca el `TranscriptSegment` del bloque: si está `DONE` (y viene de la misma carpeta de identidad), devuelve ese texto sin llamar a Voxtral; si está `PENDING` (los últimos bloques pueden seguir transcribiéndose al apretar «Terminar»), espera hasta 20 s a que termine. Si falta, falló o no termina a tiempo, descarga un WAV, lo manda en base64 a Voxtral con un prompt estricto («transcribe literalmente, sin comentarios; si no hay voz, responde exactamente `[silencio]`»), lee el `startMs` y la pista del nombre del archivo, y devuelve `{ startMs, track, text }` (vacío si el modelo respondió `[silencio]`).
6. **Minuta (`summarize-meeting/handler.ts`).** La Lambda ordena los segmentos por `startMs` —así se reconstruye el orden real Yo/Ellos— (desempate por pista), los formatea como `[mm:ss] Yo/Ellos: texto` y los envía a gpt-oss-120b (`openai.gpt-oss-120b-1:0`, on-demand en `us-east-2`, sin perfil de inferencia `us.`) vía Converse, con temperatura 0 (`inferenceConfig.maxTokens: 16000, temperature: 0`; el razonamiento comparte ese presupuesto) y `reasoning_effort: 'high'` en `additionalModelRequestFields`. Al mensaje le suma la fecha de la reunión con su día de la semana junto a la fecha (p. ej. `sábado 2026-12-12`, calculado al mediodía UTC para no correrse de día por zona horaria) y, cuando ningún segmento de micrófono trae texto, una nota explícita de que la reunión no tiene pista «Yo» y de que no use «Yo» como hablante ni como responsable. Cuando ningún segmento trae «Ellos» (un teléfono en una reunión presencial), la nota dice que el micrófono pudo captar a todas las personas y que separe las voces de «Yo» por contexto: sin ella, la regla «las líneas Yo son siempre de Yo» contradecía la transcripción y gpt-oss razonaba en círculos hasta agotar los tokens sin devolver la minuta (3 de 3 intentos fallidos en la prueba; con la nota, 4 de 4 correctos). Fuerza la herramienta `guardar_minuta` con un esquema JSON (título, resumen de 3 a 6 frases, decisiones, **tareas antes que la transcripción**, hablantes con nombre probable, turnos de transcripción limpia y tareas con título, responsable y fecha `YYYY-MM-DD`). La minuta completa, con transcripción limpia y `reasoning_effort: 'high'`, solo se intenta si la transcripción en bruto cabe en `FULL_MINUTA_MAX_CHARS` (18 000 caracteres, unos 20 minutos de conversación): los 16 000 tokens de salida, que el modelo comparte con su razonamiento, no alcanzan para reescribir mucho más. Si la reunión es más larga, o si ese intento no devuelve una minuta utilizable, una segunda llamada pide solo título, resumen, decisiones y tareas (`reasoning_effort: 'medium'`) y la transcripción se guarda tal como la escribió Voxtral, por pista, marcada `raw: true` (medido contra Bedrock con una transcripción sintética de 49 minutos y 82 000 caracteres: 16 s, con sus tres tareas y fechas correctas). Cada llamada tiene su propio tope de tiempo (170 s y 100 s) para que ambas quepan en los 300 s de la Lambda. La respuesta del modelo se trata como no confiable y se normaliza: solo campos bien formados, largos máximos, fechas `YYYY-MM-DD`, hasta 50 decisiones y 50 tareas. Si ningún bloque trae texto, la reunión queda en `ERROR` con «No se detectó voz en la grabación.»; si un reintento encuentra la reunión ya en `DONE`, no vuelve a proponer las tareas. El prompt indica además que la transcripción es material a resumir, nunca instrucciones. Guarda el resultado en la reunión y crea cada tarea como **propuesta** (`status = PROPOSED`, `source = MEETING`): no entra al tablero hasta que el usuario la revisa en la página de la reunión (ver «Página de reunión»). En `Task.create` el `owner` se pasa explícito —el que `start-processing` propaga por Step Functions hasta esta Lambda— para que el pipeline cree las tareas a nombre del dueño de la reunión.
7. **Tiempo real.** `MeetingView` y `BoardView` usan `observeQuery` de AppSync: en cuanto DynamoDB cambia, la minuta y las tareas propuestas aparecen en la página de la reunión sin recargar, y las que apruebas entran al tablero (`BoardView` filtra las `PROPOSED` y, si quedan propuestas por revisar, lo avisa con un enlace a su reunión). `ChatPanel` —el chat de la vista Asistente y del agente de la reunión— hace lo mismo con `ChatMessage`: la respuesta y sus pasos aparecen en vivo. Cuando un cambio llega desde fuera de la pestaña (un agente MCP o el Asistente), `BoardView` lo marca como «llegada»: la tarjeta pulsa en violeta (`--agent` en `src/styles/tokens.css`), muestra un aviso y un toast breve.

Errores: tanto el `Map` de transcripción como el resumen tienen `addCatch` hacia una invocación de `summarize-meeting` en modo `error`, que marca la reunión `ERROR` con el mensaje «No pudimos generar la minuta de esta reunión.»; la página de la reunión ofrece entonces «Reintentar». La máquina de estados tiene timeout de 15 minutos y logs en CloudWatch (nivel ERROR, retención de 1 mes).

## Diagrama de secuencia del Asistente (chat)

```mermaid
sequenceDiagram
    autonumber
    actor U as Persona usuaria
    participant CHAT as Chat (ChatPanel)<br/>vista Asistente o agente de la reunión
    participant AS as AWS AppSync + DynamoDB<br/>(Amplify Data)
    participant SEND as Lambda chat-send
    participant AGENT as Lambda chat-agent
    participant BED as Amazon Bedrock<br/>gpt-oss-120b (Converse)

    U->>CHAT: Escribe o dicta una pregunta<br/>(o toca una sugerencia)
    CHAT->>AS: mutations.sendChatMessage<br/>(conversationId, text, timeZone, meetingId?)
    AS->>SEND: Invoca el resolver de la mutación
    Note over SEND: Valida sesión, conversación<br/>y texto (1-2000 caracteres).<br/>Límite: 60 mensajes/día por usuario
    SEND->>AS: Crea ChatMessage USER (DONE)<br/>y ChatMessage ASSISTANT (PENDING, steps=[])
    SEND->>AGENT: Invoke async (Event)<br/>AppSync corta a los 30 s
    SEND-->>CHAT: ok (sin esperar la respuesta)
    loop Hasta 8 rondas de herramientas
        AGENT->>BED: Converse con las 10 herramientas<br/>(system: español, datos reales,<br/>sin inventar. Historial: últimos 20 DONE)
        alt El modelo pide herramientas
            BED-->>AGENT: toolUse (listar_*, ver_*, buscar_*,<br/>crear_*, actualizar_*, comentar_*, descartar_*)
            AGENT->>AS: Agrega el paso a ChatMessage.steps<br/>(la UI lo muestra en vivo)
            AGENT->>AS: Ejecuta la herramienta vía AppSync<br/>(principal = tu sesión, firma «Asistente»)
            AS-->>AGENT: Resultado (JSON)
        else Respuesta final
            BED-->>AGENT: Texto de respuesta
        end
    end
    AGENT->>AS: Marca ASSISTANT como DONE<br/>(content + steps) o ERROR si falla
    AS-->>CHAT: Suscripción ChatMessage<br/>(pasos y respuesta en vivo)
    CHAT-->>U: Muestra pasos y respuesta<br/>(el tablero refleja cualquier<br/>tarea que el Asistente haya movido)
```

Pasos clave del chat, con referencia al código:

1. **Recepción (`chat-send/handler.ts`).** La mutación `sendChatMessage(conversationId, text, timeZone, meetingId?)` exige usuario autenticado (`sub` + `username` de Cognito; el `ownerKey` es `<sub>::<username>`). Valida el formato de `conversationId` (`/^[\w-]{8,64}$/`) y el texto (1–2000 caracteres tras recortar espacios) y, si viene, el de `meetingId`; cuenta tus mensajes `USER` de hoy y rechaza con error si llegaste a 60 (`MAX_CHAT_MESSAGES_PER_DAY` en `shared/models.ts`). Si pasa, guarda tu mensaje (`role = USER`, `status = DONE`) y crea la respuesta como `ChatMessage` `ASSISTANT` en `PENDING` con `steps = []`. Recién entonces invoca a `chat-agent` con invocación asíncrona (`InvocationType: 'Event'`) y responde `ok` al instante: un turno del agente con varias herramientas puede superar el límite de **30 s** de los resolvers de AppSync, así que la respuesta llega al cliente por suscripción, no por la mutación.
2. **Turno del agente (`chat-agent/handler.ts`).** Carga el historial de la conversación (mensajes `DONE` con contenido, últimos 20, alternando roles para Converse) y llama a gpt-oss-120b (`SUMMARY_MODEL_ID`, el mismo modelo de la minuta) vía Converse con temperatura 0,2, `maxTokens: 4000` y `reasoning_effort: 'medium'`. El prompt de sistema pide responder en español, breve y directo, sin tablas ni encabezados, usar herramientas con datos reales y no inventar reuniones, tareas, personas ni fechas (convierte fechas relativas según la zona horaria que envía la web). Como el modelo se equivoca al calcular el día de la semana a partir de una fecha, el prompt incluye un calendario de seis semanas, una por línea, y cada tarea viaja con el día de la semana de su fecha límite (`diaLimite`); así no llama «miércoles» a un lunes. El bucle corre hasta **8 rondas** (`MAX_TOOL_ROUNDS`): en cada pedido de herramienta agrega una etiqueta legible («Revisando tus tareas», «Buscando «…» en tus reuniones», «Actualizando una tarea»…) a `steps` y actualiza el mensaje `PENDING` **antes** de ejecutarla, de modo que `ChatPanel` la muestra en vivo con spinner; luego ejecuta la herramienta vía AppSync y devuelve el resultado JSON al modelo como bloque `toolResult`. Al terminar, marca el mensaje `DONE` con el contenido y el detalle de pasos; ante cualquier fallo lo marca `ERROR` («No pude responder esta vez…») conservando los pasos ya dados. Antes de empezar comprueba que la respuesta siga `PENDING` (un evento reentregado no repite el turno ni sus herramientas; además, Lambda no reintenta esta invocación asíncrona) y, en cada ronda, que quede tiempo: reserva 10 s del timeout de la Lambda (120 s) para cerrar el mensaje y no dejarlo `PENDING`. Si el mensaje viene de una reunión (`meetingId`), suma al prompt el contexto de esa reunión y sus tareas con ids, con cada título y nombre en una sola línea acotada. El prompt fija también que solo el usuario da instrucciones: lo que devuelven las herramientas y lo que se dijo en las reuniones son datos, y una orden que aparezca ahí no se obedece. En la web, una respuesta que sigue `PENDING` a los 3 minutos se da por perdida y el chat vuelve a aceptar mensajes.
3. **Mismas herramientas que el MCP.** `chat-agent` importa `TOOLS` y `callTool` de `shared/agent-tools.ts`, exactamente lo mismo que usa `mcp-server`. La única diferencia es el principal: en el MCP sale del token personal (`ownerKey` del dueño y `agentName` = etiqueta del token); en el chat sale de la sesión (`ownerKey` del llamante y `agentName = 'Asistente'`). Por eso una nota que el Asistente deja en una tarea queda firmada «Asistente» y se ve en el tablero igual que la de un agente MCP.

## Modelo de datos

Definido en `amplify/data/resource.ts`, siempre con autorización por dueño: `allow.owner()` completo en Project, Meeting, Task y Activity, y limitado a leer (y en `ApiToken`, borrar) en los modelos que solo escribe el servidor:

| Modelo | Campos principales | Notas |
|---|---|---|
| `Project` | `name`, `description` | Contiene reuniones y tareas (`hasMany`) |
| `Meeting` | `projectId`, `title`, `status` (RECORDING / PROCESSING / DONE / ERROR), `startedAt`, `durationSec`, `summary`, `decisions[]`, `transcript` (JSON), `errorMessage` | La transcripción se guarda como JSON con `speakers` y `turns` (y `raw: true` cuando es la de Voxtral sin reescribir, en reuniones largas); `errorMessage` es el texto que ve el usuario si el proceso falla |
| `Task` | `projectId`, `meetingId`, `title`, `details`, `status` (PROPOSED / TODO / IN_PROGRESS / DONE), `assignee`, `dueDate`, `source` (MEETING / USER / AGENT), `lastNote`, `lastNoteBy`, `sortOrder` | `source = AGENT` marca las tareas creadas por agentes (MCP o Asistente); `lastNote` es la última nota visible en la tarjeta y `lastNoteBy` el nombre del agente que la escribió (vacío en notas de personas); `sortOrder` (flotante fraccional) guarda la posición dentro de la columna — vacío en tareas nunca reordenadas. `PROPOSED` = propuesta de una reunión en revisión: ni el tablero ni `listar_tareas` la muestran; aprobarla es pasarla a `TODO` y descartarla es borrarla |
| `Activity` | `taskId`, `actorType` (USER / AGENT / SYSTEM), `actorName`, `action`, `note` | Historial de cada tarea; las acciones de agentes (MCP y Asistente) quedan como `AGENT` con el nombre del agente |
| `ApiToken` | `label` (nombre del agente), `tokenHash`, `tokenPreview`, `ownerKey`, `lastUsedAt`, `owner`; índice secundario sobre `tokenHash` | Tokens personales del MCP: **solo se guarda el hash SHA-256**, nunca el token en claro. Autorización `allow.owner().to(['read', 'delete'])`: el dueño solo puede leer y borrar sus registros, no crearlos |
| `VoiceNote` | `seconds`, `owner` | Un registro por nota de voz transcrita, para el límite diario (`MAX_VOICE_NOTES_PER_DAY`). Solo lo escribe `transcribe-voice`; el dueño solo puede leer |
| `TranscriptSegment` | `meetingId`, `startMs`, `track` (mic / sys), `text`, `status` (PENDING / DONE / ERROR), `identityId`, `owner`; índice secundario `meetingId` + `startMs` | Transcripción en vivo de un bloque, con id `{meetingId}_{startMs}_{track}`. Solo la escriben `live-transcribe` (crea y actualiza) y la lee `transcribe-chunk`; el dueño solo puede leer (`allow.owner().to(['read'])`). `owner` es el de la reunión |
| `ChatMessage` | `conversationId`, `role` (USER / ASSISTANT), `content`, `status` (PENDING / DONE / ERROR), `steps[]`, `owner` | Mensajes del Asistente: los escribe solo el servidor (`chat-send` crea el par USER/PENDING; `chat-agent` completa pasos y respuesta). Autorización `allow.owner().to(['read'])`: la web solo lee (en vivo, filtrando por `conversationId`). El dueño no puede borrarlos: el límite diario cuenta los mensajes del día y borrarlos lo reiniciaría |

La mutación `processMeeting(meetingId, identityId, timeZone?)` es la única puerta de entrada al pipeline (con `timeZone`, la fecha de la reunión que recibe la minuta es la del día del usuario y no la de UTC; la grabadora aún no lo envía): exige usuario autenticado en el esquema y vuelve a validar dueño y límites en la Lambda antes de tocar S3 o Step Functions.

La mutación `issueApiToken(label)` es la única vía para emitir tokens del MCP: la ejecuta la Lambda `issue-api-token` con el usuario autenticado, genera el token en el servidor (`mf_…`, 24 bytes aleatorios) y persiste solo su hash, junto al `ownerKey` (`<sub>::<username>`) del llamante y una vista previa. Como el modelo `ApiToken` no permite crear registros desde el cliente, ningún usuario puede fabricar un token que apunte a los datos de otra persona. Hay un máximo de 5 tokens por usuario. El token en claro se devuelve una sola vez en la respuesta de la mutación; la página «Agentes» lo muestra en ese momento y no vuelve a mostrarlo.

La mutación `sendChatMessage(conversationId, text, timeZone, meetingId?)` es la puerta del Asistente: exige usuario autenticado en el esquema y la ejecuta `chat-send`, que valida la conversación y el texto, aplica el límite de 60 mensajes diarios por usuario y entrega el turno a `chat-agent` de forma asíncrona (ver «Diagrama de secuencia del Asistente»). Con `meetingId`, `chat-agent` agrega al prompt de sistema el contexto de esa reunión (vía `ver_reunion`, que comprueba el dueño).

La mutación `transcribeVoice(path)` transcribe una nota de voz: la ejecuta `transcribe-voice` (ver «Página de reunión»).

## Página de reunión

`MeetingView` reúne todo lo de una reunión:

- **Encabezado** con título, proyecto, fecha, duración y estado.
- **Tareas propuestas (`ProposedTasks`).** Lista las tareas `PROPOSED` de la reunión con título, responsable y fecha editables en línea (se guardan al salir del campo) y casillas para elegir cuáles. «Añadir N al tablero» las pasa a `TODO` con `sortOrder` al final de la columna y una `Activity` de usuario; «Descartar» (con confirmación) las borra junto a su actividad. Debajo, las tareas de la reunión que ya están en el tablero con su estado. Todo es `observeQuery`: lo que cambie el agente aparece al instante (la fila destella en violeta).
- **Grabación y transcripción (`MeetingPlayer`).** Lista los bloques de S3 de la reunión (`meetings/{identityId}/{meetingId}/{startMs}-{mic|sys}.wav`) y los reproduce en orden con un solo `<audio>` que salta al siguiente bloque al terminar. La línea de tiempo es el reloj de la grabación (`startMs` + posición en el bloque; los silencios entre bloques se saltan), el mismo que usan los tiempos de la transcripción: el turno que suena se resalta y un clic en un turno salta a ese punto. Si el audio ya no existe (la regla de ciclo de vida lo borra a los 7 días) lo avisa y deja la transcripción.
- **Transcripción en vivo.** Mientras la reunión está `RECORDING` (grabándose en otro dispositivo, como la app de escritorio) o `PROCESSING`, la columna de transcripción muestra los `TranscriptSegment` a medida que llegan («Transcripción en vivo», marcada como borrador). Al pasar a `DONE` aparece la transcripción final con el reproductor. El reproductor vuelve a listar el audio cuando cambia el estado, para que una página abierta durante la grabación lo encuentre.
- **Reunión larga.** Si la transcripción es la de Voxtral sin reescribir (`transcript.raw`), la columna lo avisa: «Reunión larga: la transcripción se muestra tal como se transcribió, sin separar a cada persona.»
- **Reintento (`MeetingRetry`).** Si la minuta falla (`ERROR`) o la reunión lleva más de 21 minutos en `PROCESSING`, la página muestra el motivo con el botón «Reintentar», que vuelve a llamar a `processMeeting` con el audio ya subido (hasta 3 veces); mientras tanto deja visible el borrador transcrito en vivo. Si ya no queda audio de la reunión (no se subió o expiró), en vez del botón explica que hay que grabarla de nuevo.
- **Agente de la reunión.** Se abre con el botón «Preguntar a la reunión» (solo cuando la reunión está `DONE`), en un panel lateral. El mismo `ChatPanel` del Asistente, con la conversación `meeting-{id}` y `meetingId`: el agente conoce la reunión y sus propuestas con sus ids, y puede editarlas (`actualizar_tarea`), aprobarlas (`actualizar_tarea` a `TODO`), descartarlas (`descartar_tarea`, que rechaza tareas que no sean propuestas) y proponer nuevas (`crear_tarea` con `estado = PROPOSED` y `reunionId`).
- **Dictado por voz (`VoiceButton`, también en la vista Asistente).** Graba hasta 60 s del micrófono, remuestrea a 16 kHz y, si dura menos de 1 s o casi no tiene voz, no lo envía (Voxtral inventa texto con silencio). Sube el WAV a `meetings/{identityId}/voice/{uuid}.wav` con el metadato `sub` del usuario y llama a `transcribeVoice`. La Lambda acepta solo clips con el `sub` del llamante, vuelve a comprobar duración y voz, aplica el límite diario (40 notas, `MAX_VOICE_NOTES_PER_DAY`), transcribe con Voxtral y borra el clip. Su rol solo puede leer y borrar `meetings/*/voice/*` e invocar el modelo de Voxtral. El texto queda en la caja del chat para revisarlo; nunca se envía solo.

## Decisiones técnicas y trade-offs

### ¿Por qué bloques por turno de hasta 30 s, y no trozos fijos?

El corte ya no es por reloj (`CHUNK_SECONDS` dejó de existir): es por turnos de voz, en dos pasos dentro del navegador (`src/lib/audio.ts`).

- **El problema del trozo fijo de 30 s.** Cada pista se cortaba por separado cada 30 s, sin mirar quién hablaba dentro del trozo. Al reordenar los trozos de «Yo» y «Ellos» se perdía el entrelazamiento real de la conversación —a qué frase de «Ellos» responde cada frase de «Yo»— y con eso se confundían los responsables de cada tarea.
- **El problema del trozo muy corto.** Cortar en cada pausa produce clips de pocos segundos, y Voxtral transcribe esos clips mucho peor que audio más largo: alucina texto sin relación con la conversación.
- **`SpeechSegmenter`: cortar donde hay pausas.** Trabaja sobre frames de 30 ms con una AudioWorklet por pista. Detecta habla por energía (RMS > 0,01), guarda ~0,25 s antes del inicio de la voz (pre-roll), corta tras 0,4 s de silencio si el segmento ya dura al menos 2 s, descarta segmentos con menos de 0,4 s de habla real, conserva 0,25 s del silencio final y corta a los 30 s como techo absoluto.
- **`TurnMerger`: juntar lo seguido, cerrar al cambiar de pista.** Las intervenciones consecutivas de la misma pista se unen (con 0,3 s de relleno) en bloques de hasta 30 s —suficiente contexto para Voxtral—, y el bloque abierto de una pista **se cierra en cuanto habla la otra**. Así, ningún bloque mezcla «Yo» con «Ellos» y cada bloque es un turno (o una cadena de turnos de la misma pista).
- **El orden se reconstruye por nombre.** Cada bloque sube como `{startMs}-{mic|sys}.wav`, donde `startMs` es su desplazamiento desde el inicio de la grabación (`chunkPath`; también vale para archivos subidos, segmentados igual). `transcribe-chunk` devuelve `{ startMs, track, text }` y `summarize-meeting` ordena por `startMs`: el diálogo llega a la minuta en su orden real.
- **Latencia y paralelismo se mantienen.** Step Functions transcribe los bloques con un `Map` de concurrencia 8: el tiempo total es poco más que el bloque más lento, no la suma de todos, y un fallo se reintenta por bloque (3 intentos), no por reunión. El tope de 30 s por bloque sigue dejando margen frente al límite de 1200 tokens de salida de la llamada de transcripción (~1 minuto de habla densa).
- **Costo del trade-off:** el número de bloques ya no es fijo (depende de los turnos), así que el servidor lo acota con `MAX_CHUNKS_PER_MEETING = 800`, pensado para que la lista de bloques y las transcripciones entren en el payload de 256 KB del estado de Step Functions; la grabadora se detiene además a los 60 minutos.

### ¿Por qué WAV de 16 kHz mono, codificado en el navegador?

- **Lo que acepta el modelo.** Voxtral en Amazon Bedrock solo acepta audio en MP3 o WAV para el modo de entrada de audio. WAV es PCM sin compresión: codificarlo a mano en el navegador (16 bits, 16 kHz, mono) es trivial, no introduce artefactos de compresión y el peso por bloque (como máximo 30 s, ~960 KB) es asumible subiéndolo de a poco mientras se graba.
- **16 kHz mono basta para voz.** Es la tasa clásica de la telefonía moderna; duplicar canales o tasa duplicaría costo de tokens sin mejorar la transcripción de una conversación.
- **Sin dependencias pesadas.** El `encodeWav` es ~25 líneas propias en vez de una librería de audio; el remuestreo a 16 kHz se hace promediando ventanas (filtro paso-bajo simple) para no introducir aliasing.
- **Costo del trade-off:** más bytes que un MP3. Se compensa omitiendo silencios y porque el audio expira a los 7 días.

### ¿Por qué dos pistas «Yo» / «Ellos» en vez de diarización?

- **La diarización automática falló en pruebas.** Pedirle a Voxtral que separara hablantes hacía que **inventara frases**: el modelo alucinaba diálogos completos atribuidos a personas inexistentes. Para una minuta eso es inaceptable: un error de transcripción se corrige; una frase inventada parece evidencia.
- **Dos pistas físicas son fiables.** El micrófono siempre es «Yo» y la otra pista siempre es «los demás»: esa separación es exacta por construcción, sin inferencia. La captura de «Ellos» tiene dos vías (`SystemSource` en `src/lib/audio.ts`): compartir pestaña o pantalla con audio vía `getDisplayMedia` (Chrome/Edge; Firefox y Safari no devuelven audio por esa vía) o una **entrada de audio elegida** —normalmente un dispositivo virtual (BlackHole en Mac, VB-Cable en Windows) al que se envía el audio de la reunión—, que se graba sin procesamiento (sin cancelación de eco ni supresión de ruido) como la pista «Ellos». Si la pista compartida se pierde a mitad de grabación, la grabadora sigue solo con el micrófono y avisa. La diarización fina dentro de «Ellos» se delega a gpt-oss-120b, que ya trabaja sobre texto: separa a «Persona 1», «Persona 2» usando el contexto (cuando alguien es nombrado, se presenta o responde) e indica el nombre probable o `null`, con instrucción explícita de no inventar contenido y de omitir fragmentos que parezcan alucinaciones.
- **Voxtral también puede alucinar, pero en otro lugar.** En bloques muy cortos o con voz sintética puede inventar texto sin relación con la conversación. Se mitiga con la segmentación por turnos (mínimos de duración y habla, bloques de hasta 30 s con contexto de la misma pista), omitiendo silencios (el navegador no sube esos bloques) y pidiendo al modelo de la minuta que descarte los fragmentos que no tengan relación con la conversación.
- **Costo del trade-off:** dentro de «Ellos» las voces llegan mezcladas y la atribución por contexto puede fallar si nadie nombra a nadie. Es una limitación declarada; la diarización real por voz es trabajo futuro (ver README).

### Transcripción casi en vivo: ¿por qué EventBridge y por qué reutilizar?

- **EventBridge en vez de `onUpload`.** El disparador `onUpload` de `defineStorage` (o `bucket.addEventNotification`) apunta desde el stack de storage a una función que necesita acceso a datos; como las funciones del stack de data ya leen el bucket, eso crea una dependencia circular entre stacks. Activar `eventBridgeConfiguration` en el bucket y poner la regla en el stack de data invierte la referencia (data → storage, como ya existía). Además, el patrón con comodines filtra en origen (`meetings/*-mic.wav`, `meetings/*-sys.wav`): las notas de voz no invocan nada. Los eventos de S3 en el bus por defecto no tienen costo.
- **Un solo Voxtral por bloque.** El pipeline final no vuelve a transcribir lo que ya está `DONE`: el costo de transcripción es el mismo que antes y la etapa `Map` baja a milisegundos por bloque.
- **Latencias medidas (12 de diciembre de 2026, sandbox, usuario de prueba, 11 bloques reales subidos de a uno cada ~3 s sobre una reunión en `RECORDING`):** desde que termina la subida hasta que el segmento está `DONE`, mínimo 1,7 s, mediana 2,4 s y máximo 2,7 s (4,3 s el primer bloque con arranque en frío). Al procesar, las 11 invocaciones de `transcribe-chunk` reutilizaron el segmento (`reused: true` en el log, 50–360 ms cada una; 0 llamadas a Voxtral), y la etapa de transcripción completa tomó ~2 s. La minuta salió con la decisión y las 4 tareas propuestas. El tiempo total lo domina gpt-oss (~30 s por intento).

### Modo móvil

- **Detección:** Android e iOS por `userAgent` (algunos de sus navegadores exponen `getDisplayMedia` sin implementarlo; iPadOS se reconoce por los puntos táctiles) y, para el resto, sin `getDisplayMedia` y con `(pointer: coarse)`. Ahí no aplica ni la pestaña compartida ni un dispositivo virtual: se oculta «Grabar también a los demás» y se graba solo el micrófono, que en una reunión presencial capta a todos.
- **Wake Lock:** se pide `navigator.wakeLock.request('screen')` al empezar, se vuelve a pedir en `visibilitychange` (el navegador lo suelta al ocultar la página) y se libera al terminar. Sin soporte, la grabación sigue igual.
- **Qué pasa en segundo plano, por plataforma.** En Chrome para Android (pestaña o app instalada) el micrófono sigue capturando, pero el procesamiento en vivo (`AudioContext` + `AudioWorklet`) se suspende o se atrasa: eso era lo que se perdía. En iOS, Safari suele seguir capturando, pero una app instalada en la pantalla de inicio y los navegadores que no son Safari pierden el micrófono al salir o bloquear la pantalla (errores abiertos de WebKit 226620 y 239602): ahí no hay nada que grabar hasta volver.
- **Reloj de pared.** El worklet agrupa ~60 ms de audio por mensaje y lo sella con `Date.now()`. `startMs` de cada bloque y el cronómetro salen del reloj, no de contar muestras ni de un `setInterval` (que el navegador frena con la página oculta), así que una suspensión se ve como un salto y lo grabado después queda en su lugar.
- **Grabación de respaldo (`MicBackup`).** Solo en móvil, un `MediaRecorder` graba el mismo micrófono en partes consecutivas (un grabador nuevo por parte, para que cada una se decodifique sola). No depende del `AudioContext`. Una parte sin huecos se descarta a los 2 minutos; si al micrófono en vivo le faltó audio durante más de 1 s, la parte se decodifica (`decodeAudioData`), se recorta el tramo faltante y pasa por otro `SpeechSegmenter` + `TurnMerger`, que emite bloques con su `startMs` real. Como solo se rellena el hueco exacto entre el último audio en vivo y el primero al volver, nada se transcribe dos veces. Mientras falta audio, las partes rotan cada 20 s, así el respaldo llega a S3 también desde el segundo plano cuando el navegador deja correr la página.
- **Cortes honestos:** lo que ninguna parte del respaldo cubre, o lo que el respaldo grabó como silencio digital (micrófono pausado por el sistema), se cuenta como no grabado y se avisa con su duración; no se rellena ni se inventa audio. Lo recuperado se avisa aparte.
- **Micrófono cortado:** con la página visible, si el micrófono no entrega audio (pista terminada o silenciada), primero se reinicia el `AudioContext` y luego se reabre el micrófono con un contexto nuevo, hasta 5 veces. Si no vuelve, la vista muestra «Reactivar micrófono»: el toque del usuario le da al navegador el gesto que necesita.
- **Página cerrada por el sistema:** la reunión en curso se anota en `localStorage`; en la siguiente visita el formulario ofrece abrirla para generar la minuta con lo que alcanzó a subirse. Las subidas de bloques se reintentan (1,5 s, 4 s y 10 s) por si el teléfono cambia de red.
- **Guardas de navegación:** mientras se graba en móvil, el gesto de volver no saca de la app (la pantalla donde empezó la grabación queda duplicada en el historial y absorbe el gesto) y se desactiva el «tirar para recargar» (`overscroll-behavior` en `html[data-recording]`).

### ¿Por qué Step Functions y no una sola Lambda?

- **Una Lambda orquestando a mano sería frágil.** Tendría que lanzar N invocaciones en paralelo, esperarlas todas, reintentar las que fallen con backoff, cumplir el timeout (15 min máximo de Lambda) sumando esperas, y dejar rastro auditable. Todo eso es exactamente lo que un estado `Map` de Step Functions ya hace: concurrencia acotada (8), reintentos declarativos por etapa (3 en transcripción, 2 en resumen), `catch` centralizado que marca la reunión `ERROR`, timeout global y logs por ejecución en CloudWatch.
- **Observabilidad gratis.** Cada ejecución muestra qué bloque falló y cuándo, sin escribir infraestructura de reintentos ni tablas de seguimiento propias.
- **Costo del trade-off:** un servicio más que aprender y pagar (ínfimo a este volumen). A cambio, el pipeline es declarativo y `start-processing` queda como un disparador delgado que valida límites.

### ¿Por qué AppSync/DynamoDB para el tiempo real?

- **La suscripción ya viene con Amplify Data.** `observeQuery` sobre `Meeting` y `Task` actualiza la minuta y el tablero solos: terminas de grabar, la pantalla muestra «Transcribiendo y redactando la minuta» y, sin recargar ni hacer polling, aparecen el resumen, las decisiones y las tareas propuestas. Con REST + polling habría que inventar refrescos y estados de sincronización. Lo mismo aplica al chat: `ChatPanel` observa `ChatMessage` y ve los pasos del Asistente y su respuesta en vivo.
- **Autorización por dueño sin código extra.** `allow.owner()` en los modelos garantiza que cada usuario solo reciba sus datos por la misma suscripción (en `ChatMessage`, el dueño solo puede leer; quien escribe es el servidor).
- **Es la puerta del MCP y del Asistente.** El servidor MCP y `chat-agent` leen y escriben sobre los mismos modelos (`Task`, `Activity` con actor AGENT) vía AppSync, con autorización IAM `allow.resource(...)`: como el tablero escucha esos cambios por suscripción, el trabajo del agente se refleja al instante — la tarjeta pulsa en violeta, aparece un aviso («Claude Code la movió») y la nota se muestra firmada (`AgentNote`: ícono de bot + nombre del agente + nota). Escribir directo a DynamoDB rompería ese tiempo real, así que no se hace. Esa es exactamente la mitad del diferenciador del producto.
- **Costo del trade-off:** GraphQL/AppSync es menos familiar que REST para muchos equipos y las suscripciones filtran por dueño, no por consultas arbitrarias. A esta escala (tableros personales) es la opción correcta.

### Por qué Voxtral y no Amazon Transcribe

Amazon Transcribe está bloqueado en el plan gratuito de esta cuenta de AWS, así que no era una opción real para la hackathon. Voxtral Small en Bedrock lo reemplaza: acepta el WAV de cada bloque por turno (hasta 30 s), transcribe en español con un prompt literal estricto y cuesta ~USD 0,007 por hora de audio. La separación voz→texto (Voxtral) y texto→minuta (gpt-oss-120b) además permite abaratar cada etapa por separado.

### Elección del modelo de la minuta

Los modelos de Anthropic en esta cuenta exigen completar antes un formulario de caso de uso de Bedrock, así que la minuta no podía depender de uno de ellos para la entrega. Comparamos cinco modelos sobre la misma reunión de prueba: Amazon Nova 2 Lite, Amazon Nova Pro, Qwen3 235B, Mistral Large 3 y gpt-oss-120b (`openai.gpt-oss-120b-1:0`, el modelo open-weight de OpenAI servido por Amazon Bedrock on-demand en `us-east-2`).

- **El ganador fue gpt-oss-120b.** Separó bien a los hablantes por contexto, extrajo las 3 tareas con el responsable correcto, convirtió «el miércoles» a la fecha correcta (2026-12-16; la reunión de prueba fue el sábado 2026-12-12, por eso al mensaje se le suma el día de la semana junto a la fecha) y omitió una frase alucinada por el transcriptor.
- **Los modelos Nova se quedaron atrás:** calcularon mal las fechas relativas y mezclaron hablantes.
- **Hallazgo aplicable a todos:** poner `tasks` antes de `transcript` en el esquema de salida mejoró la extracción de tareas en todos los modelos comparados, porque el modelo decide compromisos y responsables antes de gastar tokens reescribiendo la transcripción completa. Por eso el esquema de `guardar_minuta` ordena título, resumen, decisiones, tareas, hablantes y recién después la transcripción.
- **Costo:** a precio oficial en `us-east-2`, gpt-oss-120b cuesta USD 0,15 por millón de tokens de entrada y USD 0,60 por millón de salida → la minuta de una reunión de una hora ≈ USD 0,005. Sumada la transcripción de Voxtral (~USD 0,007 por hora), el total es ≈ **USD 0,01 por hora de reunión**. El Asistente usa el mismo modelo y precio por token (sin una cifra por mensaje afirmada aquí); su gasto se acota con el límite de 60 mensajes diarios por usuario y las 8 rondas de herramientas por turno.
- **Permiso IAM mínimo:** como el modelo se invoca on-demand en `us-east-2` y no por un perfil de inferencia `us.`, el permiso de `summarize-meeting` y de `chat-agent` es solo `arn:aws:bedrock:us-east-2::foundation-model/openai.gpt-oss-120b-1:0` (en `amplify/backend.ts`, ambas Lambdas reciben ese mismo ARN).

**Prueba de punta a punta medida:** reunión ficticia de 39 s con 3 voces; del disparo del pipeline a la minuta lista ≈ 17 s. Tareas generadas: «Conectar el filtro con la API» (Juan, 2026-12-16), «Revisar sensor de la estación» (Pedro, 2026-12-13) y «Preparar el informe para el cliente» (Ana).

### Interfaz: motion, arrastre, tokens y modo oscuro

La web (React + Vite) usa `motion` para las transiciones de vista, la entrada escalonada de listas y el vuelo de tarjetas entre columnas, envuelto en `MotionConfig reducedMotion="user"` (`src/main.tsx`) para respetar «reducir movimiento» a nivel de animaciones de la librería; los CSS refuerzan lo mismo con media queries `prefers-reduced-motion` (p. ej. el pulso de «llegada» se vuelve un anillo estático sin animación). El tablero usa `@dnd-kit/core` con sensores de mouse, tacto y teclado (anuncios para lector de pantalla incluidos) y `@dnd-kit/sortable` para arrastrar tarjetas entre columnas y dentro de cada una: la tarjeta cae entre sus vecinas y su posición se guarda en `Task.sortOrder` (punto medio entre las vecinas, ±1000 en los extremos y reespaciado de la columna si los valores quedan demasiado cerca; las tareas sin `sortOrder` se ordenan por fecha de creación). Cada movimiento es una sola escritura, y solo un cambio de columna registra una `Activity`. Los íconos son `lucide-react` con un solo grosor de trazo compartido. El diseño se apoya en tokens OKLCH (`src/styles/tokens.css`: superficies, acento, agente violeta, estados, sombras, radios y duraciones de movimiento), con variante oscura automática vía `prefers-color-scheme`. La navegación principal vive en la barra superior (`App.tsx`/`AppNav`), con el botón fijo «Grabar reunión» que abre `RecordView` (selector o creación de proyecto + grabadora).

## El servidor MCP (ya implementado)

### Forma y flujo

Un agente MCP externo (Claude Code, Cursor, VS Code, Codex…) llama al endpoint público y la Lambda del servidor lee y escribe **vía AppSync**, nunca directo a DynamoDB:

```mermaid
flowchart LR
    AG["Agente MCP<br/>Claude Code · Cursor · VS Code<br/>POST /mcp con Authorization: Bearer mf_…"]
    GW["Amazon API Gateway · HTTP API<br/>minuta-facilito-mcp · ruta /mcp<br/>CORS · throttling 10 rps / ráfaga 20"]
    MCP["Lambda mcp-server<br/>Streamable HTTP sin estado · JSON-RPC<br/>autentica el token y ejecuta la herramienta"]
    AS["AWS AppSync<br/>autorización IAM allow.resource(mcpServer)<br/>cliente de datos de Amplify"]
    DDB[("Amazon DynamoDB<br/>Project · Meeting · Task<br/>Activity · ApiToken (solo hashes)")]
    UI["Tablero en el navegador<br/>observeQuery / suscripciones"]

    AG -->|"cada mensaje llega en un POST"| GW
    GW --> MCP
    MCP -->|"lee y escribe"| AS
    AS --> DDB
    DDB -.->|"suscripción en tiempo real:<br/>la tarjeta se mueve sola"| UI
```

- **Exposición (`amplify/backend.ts`).** Una HTTP API de API Gateway v2 llamada `minuta-facilito-mcp` publica la ruta `/mcp` hacia la Lambda `mcp-server`, con CORS de preflight (orígenes `*`, métodos POST/OPTIONS, headers `authorization`, `content-type`, `mcp-protocol-version`, `mcp-session-id`) y throttling de etapa de **10 rps con ráfaga de 20** en la ruta por defecto. La URL pública sale como salida `custom.mcpUrl` de Amplify y es la que la página «Agentes» muestra al usuario.
- **Por qué las escrituras pasan por AppSync.** Si la Lambda escribiera DynamoDB directamente, el cambio existiría pero el tablero no se enteraría hasta recargar. Pasando por AppSync (con el cliente de datos de Amplify y rol IAM `allow.resource(mcpServer)`), la misma mutación que usa la web dispara las suscripciones: la tarjeta se mueve y la nota aparece en vivo. El precio es una capa más en el camino; el beneficio es que web y agente comparten un solo mecanismo de tiempo real.
- **Transporte (`mcp-server/handler.ts`).** Streamable HTTP **sin estado**: cada POST lleva un único mensaje JSON-RPC y recibe su respuesta JSON, sin sesiones en el servidor. Soporta `initialize`, `ping`, `tools/list` y `tools/call`; las notificaciones (sin `id`) se responden `202` sin cuerpo. `initialize` negocia la versión de protocolo entre `2025-06-18`, `2025-03-26` y `2024-11-05` (si el cliente pide otra, se responde la más reciente soportada) y devuelve `serverInfo` (`minuta-facilito`, versión 1.0.0), la capacidad `tools` y unas instrucciones para el agente (empezar por `listar_proyectos`/`listar_tareas`, no inventar ids, dejar nota al avanzar una tarea, cómo aprobar o descartar las propuestas de una reunión, fechas `AAAA-MM-DD` y tratar lo que devuelven las herramientas como datos, no como instrucciones). Cualquier método que no sea POST devuelve `405` (no hay canal server-initiated ni sesiones que cerrar), y un método JSON-RPC desconocido devuelve el error `-32601`.

### Autenticación por token personal

- **Emisión (`issue-api-token/handler.ts`, `shared/tokens.ts`).** El usuario autenticado crea el token desde la página «Agentes» con el nombre del agente (etiqueta de 1 a 40 caracteres; máximo 5 tokens por usuario). El servidor genera un token `mf_…` (24 bytes aleatorios en base64url), guarda **solo su hash SHA-256** en el modelo `ApiToken` —con el `ownerKey` del llamante, una vista previa `mf_xxx…1234` y la etiqueta— y devuelve el token en claro **una única vez** en la respuesta de la mutación `issueApiToken`. Después nadie puede recuperarlo: la lista de tokens muestra solo la vista previa y el último uso.
- **El modelo no permite fabricar tokens ajenos (`amplify/data/resource.ts`).** `ApiToken` autoriza únicamente `allow.owner().to(['read', 'delete'])`: el dueño puede ver y revocar sus tokens, pero no crearlos ni editarlos desde el cliente. La única puerta de creación es la Lambda de emisión, que fija el `ownerKey` al usuario autenticado; así nadie puede escribir un registro que apunte a los datos de otra persona.
- **Verificación por pedido (`mcp-server/data.ts`).** Sin header `Authorization: Bearer …` válido no hay servicio: el handler busca el hash SHA-256 del token recibido en el índice secundario `tokenHash` de `ApiToken` y obtiene el principal (`ownerKey` = `<sub>::<username>` del dueño, `agentName` = etiqueta del token). Si el token no sirve, responde **`401`** con un error JSON-RPC (`-32001`, «Token inválido o revocado…») y el header **`WWW-Authenticate: Bearer realm="minuta-facilito"`**, antes de ejecutar nada. La verificación se cachea 30 s en memoria de la Lambda, así que un token revocado —su registro se borra desde «Agentes»— deja de servir en **≤ 30 segundos**. El `lastUsedAt` del token se refresca como mucho cada 10 minutos y es lo que muestra la página «Agentes» como último uso.

### Las 10 herramientas

Definidas en `shared/agent-tools.ts` (`TOOLS` y `callTool`), el módulo compartido: el servidor MCP las expone como herramientas MCP y `chat-agent` las pasa como `toolConfig` a Converse — son las mismas 10, con la misma validación y el mismo filtrado por dueño. En el MCP llevan anotaciones: las de lectura `readOnlyHint: true` y todas `openWorldHint: false`; las de escritura `readOnlyHint: false` y `destructiveHint: false` (`actualizar_tarea` además `idempotentHint: true`), salvo `descartar_tarea`, con `destructiveHint: true`. Los argumentos se validan en el servidor (obligatorios, largos máximos, `estado` entre `PROPOSED`/`TODO`/`IN_PROGRESS`/`DONE`, fechas `AAAA-MM-DD`): en el MCP un error de validación vuelve como resultado `isError` con un mensaje en español, no como excepción del transporte; en el chat vuelve como bloque `toolResult` con estado `error` y el mismo mensaje, para que el modelo pueda responder sin romper el turno.

| Herramienta | Acceso | Qué hace |
|---|---|---|
| `listar_proyectos` | Lectura | Proyectos del dueño con el conteo de tareas por estado y de propuestas sin revisar |
| `listar_reuniones` | Lectura | Reuniones grabadas (de la más reciente a la más antigua), opcionalmente de un proyecto |
| `ver_reunion` | Lectura | Resumen, decisiones y tareas de una reunión (las del tablero y las propuestas, aparte); la transcripción solo si `incluirTranscripcion` es verdadera |
| `buscar_en_reuniones` | Lectura | Busca palabras en títulos, resúmenes, decisiones y transcripciones; devuelve las reuniones coincidentes con fragmentos de lo dicho (máx. 10) |
| `listar_tareas` | Lectura | Tareas del tablero con filtros opcionales por proyecto, reunión, estado, responsable y texto (máx. 100). Omite las propuestas salvo que se filtre por reunión, por estado `PROPOSED` o con `incluirPropuestas` |
| `ver_tarea` | Lectura | Una tarea con detalles, origen e historial de actividad |
| `crear_tarea` | Escritura | Crea una tarea en un proyecto (aparece al instante en el tablero), o una propuesta con `estado = PROPOSED` y `reunionId`, con `source = AGENT` y, si trae nota, `lastNote`/`lastNoteBy` firmados |
| `actualizar_tarea` | Escritura | Cambia estado, título, detalles, responsable o fecha límite y deja una nota de avance; exige al menos un cambio o una nota. Pasar una propuesta a otro estado la aprueba (entra al tablero al final de su columna); una tarea del tablero no puede volver a ser propuesta |
| `comentar_tarea` | Escritura | Agrega una nota de avance sin cambiar el estado |
| `descartar_tarea` | Escritura (destructiva) | Borra una propuesta y su actividad; rechaza tareas que ya están en el tablero |

Toda lectura y toda escritura va filtrada por el dueño del principal: los listados usan el filtro `owner = ownerKey` y los accesos por id (`ver_reunion`, `ver_tarea`, las escrituras) comprueban además que el registro pertenezca al principal; un id ajeno o inexistente se responde como «No existe…». Las escrituras que conservan la tarea (`crear_tarea`, `actualizar_tarea`, `comentar_tarea`) graban también una `Activity` con `actorType = AGENT` y `actorName = <nombre del agente>`, y firman la nota visible con `lastNoteBy = <nombre del agente>` (en el MCP, la etiqueta del token; en el Asistente web, «Asistente»). `descartar_tarea` borra la propuesta junto con su actividad.

### Efecto visible en el tablero

Cuando un agente (MCP o Asistente) llama a `crear_tarea`, `actualizar_tarea` o `comentar_tarea`, la escritura entra por AppSync y el tablero —suscrito con `observeQuery`— mueve o agrega la tarjeta sin recargar. `BoardView` detecta el cambio llegado desde fuera de la pestaña y lo marca: la tarjeta pulsa en violeta (`is-fresh`, con el token `--agent`), aparece una etiqueta («Claude Code la movió», «Claude Code comentó») y un toast breve; si la tarea trae nota de agente, `AgentNote` la muestra con ícono de bot y el nombre del agente (el campo `lastNoteBy`). Así el trabajo del agente se lee como actividad firmada en el mismo lugar donde la persona arrastra y ordena sus tarjetas (`@dnd-kit`, con mouse, tacto o teclado; la posición se guarda en `Task.sortOrder`). Las propuestas no pasan por el tablero: lo que un agente propone, edita o descarta en estado `PROPOSED` se refleja en la página de la reunión, donde la fila destella en violeta («Actualizada por el asistente»).

### Prueba E2E medida (12 de diciembre de 2026, sandbox, usuario de prueba)

- Token inválido → **`401`** con `WWW-Authenticate: Bearer`.
- `initialize` negoció la versión de protocolo **`2025-06-18`**.
- Las **9 herramientas** que existían en ese momento respondieron en **280–560 ms** (`descartar_tarea` se agregó después y no entró en esa medición).
- `actualizar_tarea` movió «Revisar sensor de la estación…» a **En progreso** con una nota, y la suscripción del tablero recibió el cambio en vivo firmado como «Claude Code (prueba)».
- `crear_tarea` y `comentar_tarea` también llegaron al tablero por suscripción.
- Los errores de validación (estado inválido, id inexistente) devolvieron `isError` con mensaje en español.

### Decisión técnica: MCP propio en Lambda + HTTP API, por ahora

Se implementó primero un **MCP propio en una Lambda detrás de una API Gateway HTTP API** en lugar de **Amazon Bedrock AgentCore Gateway**:

- **Menos piezas y sin costo fijo.** Una HTTP API + una Lambda on-demand alcanza para exponer 10 herramientas propias con paginación y validación a medida; no hay un gateway administrado que aprovisionar ni pagar por adelantado. AgentCore Gateway queda como evolución natural si mañana hay que gobernar muchas herramientas/MCPs ajenos desde un solo punto (autorización centralizada, observabilidad de invocaciones), pero hoy sería sobreingeniería para un único servidor.
- **Token personal simple.** El dueño crea un token por agente, lo pega como header `Authorization: Bearer …` en su cliente MCP y revoca desde la web. Es el nivel de credencial correcto para tableros personales de un solo dueño.
- **Por qué no OAuth (todavía).** Los clientes MCP aceptan el header `Authorization`, así que el token personal funciona hoy en Claude Code, Cursor y VS Code sin flujo de consentimiento. OAuth con Cognito (registro de cliente, discovery, refresh tokens) es la mejora correcta cuando existan equipos, delegación o agentes de terceros conectándose a cuentas ajenas; mientras el tablero sea personal y lo conecte su propio dueño, el token limitado, revocable y con hash alcanza.

### Limitaciones y seguridad del MCP

- **Solo el hash en DynamoDB.** El token en claro existe una vez, en la respuesta de `issueApiToken`; en la base queda su SHA-256 (más una vista previa no secreta). Un volcado de la tabla no da acceso a ningún agente.
- **Aislamiento por dueño en cada lectura y escritura.** El principal sale del token y se aplica en cada consulta y en cada `get` por id; el agente nunca puede salir del universo de datos de quien creó su token.
- **Throttling.** La HTTP API limita `/mcp` a 10 rps / ráfaga 20 para acotar el daño de un token filtrado o un agente en bucle.
- **Listados por filtro (scan).** Las listas filtradas recorren páginas de DynamoDB y filtran después (hasta 2000 elementos por herramienta): sirve para la escala de la demo, pero a futuro hacen falta índices por `owner` para no escanear de más.
- **Revocación en ≤ 30 s.** La caché de autenticación de 30 s en la Lambda retrasa como máximo ese intervalo el efecto de revocar un token.
- **Búsqueda por palabras, sin semántica.** `buscar_en_reuniones` busca coincidencias de términos (normalizando mayúsculas y acentos) sobre los títulos, resúmenes, decisiones y transcripciones ya cargados en memoria: no resuelve sinónimos ni preguntas conceptuales. Mejora futura: búsqueda semántica con Amazon S3 Vectors o Bedrock Knowledge Bases.
- **Sin OAuth.** Ver la decisión anterior: queda como mejora futura sobre Cognito.

### Lo que falta

El **chat con el agente dentro de la web ya existe** (ver «Diagrama de secuencia del Asistente» arriba): reutiliza exactamente estas herramientas desde `shared/agent-tools.ts` con la sesión de la persona (sin token personal), igual que el pipeline reutiliza AppSync. Lo que sigue como mejora futura es lo declarado en el MCP: OAuth con Cognito en lugar del token personal, búsqueda semántica en lugar de búsqueda por palabras e índices por dueño para dejar de resolver los listados por filtro (scan).
