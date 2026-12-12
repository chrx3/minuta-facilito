# Arquitectura de Minuta Facilito

Este documento describe cómo viaja una reunión desde el micrófono hasta el tablero, y por qué cada pieza está donde está. Todo el backend se define en código con Amplify Gen 2 + CDK (`amplify/backend.ts`) y corre en la Región `us-east-2`.

Estado de las piezas:

- **Implementado:** grabación en el navegador, subida a S3, mutación `processMeeting`, pipeline de Step Functions (transcripción en paralelo + minuta), datos en AppSync/DynamoDB y tablero en tiempo real.
- **En construcción:** servidor MCP en Lambda + API Gateway y chat con el agente dentro de la web. Se documentan al final de este archivo como diseño objetivo.

## Diagrama de secuencia del pipeline

```mermaid
sequenceDiagram
    autonumber
    actor U as Persona usuaria
    participant NAV as Navegador (React)
    participant S3 as Amazon S3
    participant AS as AWS AppSync<br/>(Amplify Data)
    participant START as Lambda<br/>start-processing
    participant SFN as AWS Step Functions
    participant TRANS as Lambda transcribe-chunk<br/>(xN, Map en paralelo)
    participant BED1 as Amazon Bedrock<br/>Mistral Voxtral Small
    participant SUM as Lambda<br/>summarize-meeting
    participant BED2 as Amazon Bedrock<br/>gpt-oss-120b
    participant DDB as Amazon DynamoDB

    U->>NAV: Inicia la grabación (Yo y, si aplica, Ellos)
    NAV->>AS: Crea Meeting en estado RECORDING
    loop Cada 30 segundos, y solo si hay voz
        NAV->>NAV: Codifica WAV 16 kHz mono<br/>(descarta silencio por RMS)
        NAV->>S3: uploadData meetings/{identityId}/{meetingId}/{n}-{mic|sys}.wav
    end
    U->>NAV: Termina la reunión
    NAV->>NAV: Espera a que terminen las subidas en curso
    NAV->>AS: update Meeting.durationSec
    NAV->>AS: mutations.processMeeting(meetingId, identityId)
    AS->>START: Invoca el resolver de la mutación
    START->>AS: Lee la reunión y verifica dueño y estado
    Note over START: Límites: 10 reuniones procesadas/día<br/>y máx. 240 tramos (60 min x 2 pistas)
    START->>S3: Lista meetings/{identityId}/{meetingId}/
    START->>AS: Marca Meeting como PROCESSING
    START->>SFN: StartExecution(meetingId, owner, meetingDate, chunks)
    SFN->>TRANS: Map: invoca transcribe-chunk por cada tramo<br/>(maxConcurrency 8, reintentos x3)
    loop Por cada tramo
        TRANS->>S3: GetObject del WAV
        TRANS->>BED1: InvokeModel con audio en base64<br/>(prompt: transcribe literal, solo el texto)
        BED1-->>TRANS: Texto del tramo (o [silencio] -> vacío)
        TRANS-->>SFN: Segment { index, track, text }
    end
    SFN->>SUM: Invoca summarize-meeting con los segmentos<br/>(reintentos x2)
    SUM->>BED2: Converse con la transcripción ordenada<br/>+ herramienta forzada guardar_minuta
    BED2-->>SUM: Minuta estructurada (resumen, decisiones,<br/>hablantes, transcripción limpia, tareas)
    SUM->>DDB: Actualiza Meeting a DONE<br/>(summary, decisions, transcript)
    SUM->>DDB: Crea cada Task (TODO, source=MEETING)<br/>y su Activity (SYSTEM)
    Note over AS,DDB: Si algo falla, el estado Catch marca<br/>la reunión como ERROR con mensaje claro
    AS-->>NAV: Suscripciones en tiempo real<br/>(Meeting y Task)
    NAV-->>U: Muestra la minuta y las tareas en el tablero<br/>(sin recargar la página)
```

Pasos clave, con referencia al código:

1. **Grabación (`src/lib/audio.ts`, `RecorderPanel.tsx`).** El navegador captura dos flujos independientes: el micrófono («Yo», `mic`) y el audio del sistema obtenido con `getDisplayMedia` («Ellos», `sys`). Cada flujo se acumula con un `AudioWorklet` y se vuelca cada 30 segundos como WAV PCM de 16 kHz mono, codificado a mano. Si el RMS del tramo está bajo el umbral de silencio (0,004) o el tramo dura menos de 1 segundo, **no se sube**: no pagas transcripción por aire.
2. **Subida mientras grabas.** Cada tramo se sube a S3 con `uploadData` a `meetings/{identityId}/{meetingId}/{índice}-{mic|sys}.wav` (índice con padding de 4 dígitos). Al terminar, la UI espera a que concluyan las subidas en curso antes de disparar el proceso.
3. **Arranque (`start-processing/handler.ts`).** La mutación `processMeeting` llega a esta Lambda, que valida: llamante autenticado (`sub` de Cognito), formato de `identityId`, que la reunión sea del llamante (el `owner` de Amplify empieza con su `sub`), estado `RECORDING`, límite de 10 reuniones procesadas por día y máximo de 240 tramos. Después lista el prefijo en S3, marca la reunión `PROCESSING` y arranca la máquina de estados con la lista de objetos.
4. **Transcripción (`transcribe-chunk/handler.ts`).** Step Functions recorre la lista con un estado `Map` de concurrencia máxima 8 y llama a esta Lambda por tramo, con hasta 3 reintentos y backoff exponencial. Cada invocación descarga un WAV, lo manda en base64 a Voxtral con un prompt estricto («transcribe literalmente, sin comentarios; si no hay voz, responde exactamente `[silencio]`»), y devuelve `{ index, track, text }`.
5. **Minuta (`summarize-meeting/handler.ts`).** La Lambda ordena los segmentos por índice y pista, los formatea como `[mm:ss] Yo/Ellos: texto` y los envía a gpt-oss-120b (`openai.gpt-oss-120b-1:0`, on-demand en `us-east-2`, sin perfil de inferencia `us.`) vía Converse, con temperatura 0 (`inferenceConfig.maxTokens: 8000, temperature: 0`) y `reasoning_effort: 'high'` en `additionalModelRequestFields`. Al mensaje le suma la fecha de la reunión con su día de la semana junto a la fecha (p. ej. `sábado 2026-12-12`, calculado al mediodía UTC para no correrse de día por zona horaria) y, cuando ningún segmento de micrófono trae texto, una nota explícita de que la reunión no tiene pista «Yo» y de que no use «Yo» como hablante ni como responsable. Fuerza la herramienta `guardar_minuta` con un esquema JSON (título, resumen de 3 a 6 frases, decisiones, **tareas antes que la transcripción**, hablantes con nombre probable, turnos de transcripción limpia y tareas con título, responsable y fecha `YYYY-MM-DD`). Guarda el resultado en la reunión y crea cada tarea como `TODO` con `source = MEETING`, registrando una `Activity` de sistema por tarea. Tanto en `Task.create` como en `Activity.create` el `owner` se pasa explícito —el que `start-processing` propaga por Step Functions hasta esta Lambda— para que el pipeline cree las tareas y su actividad a nombre del dueño de la reunión.
6. **Tiempo real.** `MeetingView` y `BoardView` usan `observeQuery` de AppSync: en cuanto DynamoDB cambia, la minuta aparece y las tareas entran al tablero sin recargar.

Errores: tanto el `Map` de transcripción como el resumen tienen `addCatch` hacia una invocación de `summarize-meeting` en modo `error`, que marca la reunión `ERROR` con el mensaje «No pudimos procesar la reunión. Intenta grabarla de nuevo.». La máquina de estados tiene timeout de 15 minutos y logs en CloudWatch (nivel ERROR, retención de 1 mes).

## Modelo de datos

Definido en `amplify/data/resource.ts`, todo con autorización por dueño (`allow.owner()`):

| Modelo | Campos principales | Notas |
|---|---|---|
| `Project` | `name`, `description` | Contiene reuniones y tareas (`hasMany`) |
| `Meeting` | `projectId`, `title`, `status` (RECORDING / PROCESSING / DONE / ERROR), `startedAt`, `durationSec`, `summary`, `decisions[]`, `transcript` (JSON) | La transcripción se guarda como JSON con `speakers` y `turns` |
| `Task` | `projectId`, `meetingId`, `title`, `details`, `status` (TODO / IN_PROGRESS / DONE), `assignee`, `dueDate`, `source` (MEETING / USER / AGENT), `lastNote` | `source = AGENT` y `lastNote` ya anticipan al MCP |
| `Activity` | `taskId`, `actorType` (USER / AGENT / SYSTEM), `actorName`, `action`, `note` | Historial visible de cada tarea; el tablero muestra `🤖` si la tarea viene de un agente |

La mutación `processMeeting(meetingId, identityId)` es la única puerta de entrada al pipeline: exige usuario autenticado en el esquema y vuelve a validar dueño y límites en la Lambda antes de tocar S3 o Step Functions.

## Decisiones técnicas y trade-offs

### ¿Por qué tramos de 30 segundos?

- **Latencia percibida y paralelismo.** Con 30 s por tramo, una reunión de 60 minutos (×2 pistas) suma hasta 240 invocaciones que Step Functions ejecuta con concurrencia 8: la transcripción tarda poco más que el tramo más lento, no que la suma de todos.
- **Frontier de tokens por llamada.** El prompt de transcripción limita la respuesta a 1200 tokens (~1 minuto de habla densa). Un tramo de 30 s entra cómodamente, con margen, y el modelo devuelve el texto completo sin truncar.
- **Reintento barato y localizado.** Si un tramo falla, se reintenta solo ese tramo (3 intentos), no la reunión entera.
- **Costo del trade-off:** se pierde contexto entre tramos. Se mitiga porque la segunda etapa (gpt-oss-120b) recibe la transcripción completa y ordenada, y porque cada tramo conserva su índice temporal (`mm:ss`) y su pista.

### ¿Por qué WAV de 16 kHz mono, codificado en el navegador?

- **Lo que acepta el modelo.** Voxtral en Amazon Bedrock solo acepta audio en MP3 o WAV para el modo de entrada de audio. WAV es PCM sin compresión: codificarlo a mano en el navegador (16 bits, 16 kHz, mono) es trivial, no introduce artefactos de compresión y el peso por tramo de 30 s (~960 KB) es asumible subiéndolo de a poco mientras se graba.
- **16 kHz mono basta para voz.** Es la tasa clásica de la telefonía moderna; duplicar canales o tasa duplicaría costo de tokens sin mejorar la transcripción de una conversación.
- **Sin dependencias pesadas.** El `encodeWav` es ~25 líneas propias en vez de una librería de audio; el remuestreo a 16 kHz se hace promediando ventanas (filtro paso-bajo simple) para no introducir aliasing.
- **Costo del trade-off:** más bytes que un MP3. Se compensa omitiendo silencios y porque el audio expira a los 7 días.

### ¿Por qué dos pistas «Yo» / «Ellos» en vez de diarización?

- **La diarización automática falló en pruebas.** Pedirle a Voxtral que separara hablantes hacía que **inventara frases**: el modelo alucinaba diálogos completos atribuidos a personas inexistentes. Para una minuta eso es inaceptable: un error de transcripción se corrige; una frase inventada parece evidencia.
- **Dos pistas físicas son fiables.** El micrófono siempre es «Yo» y el audio del sistema siempre es «los demás»: esa separación es exacta por construcción, sin inferencia. La diarización fina dentro de «Ellos» se delega a gpt-oss-120b, que ya trabaja sobre texto: separa a «Persona 1», «Persona 2» usando el contexto (cuando alguien es nombrado, se presenta o responde) e indica el nombre probable o `null`, con instrucción explícita de no inventar contenido y de omitir fragmentos que parezcan alucinaciones.
- **Voxtral también puede alucinar, pero en otro lugar.** En tramos muy cortos o con voz sintética puede inventar texto sin relación con la conversación. Se mitiga omitiendo silencios (el navegador no sube esos tramos) y pidiendo al modelo de la minuta que descarte los fragmentos que no tengan relación con la conversación.
- **Costo del trade-off:** dentro de «Ellos» las voces llegan mezcladas y la atribución por contexto puede fallar si nadie nombra a nadie. Es una limitación declarada; la diarización real por voz es trabajo futuro (ver README).

### ¿Por qué Step Functions y no una sola Lambda?

- **Una Lambda orquestando a mano sería frágil.** Tendría que lanzar N invocaciones en paralelo, esperarlas todas, reintentar las que fallen con backoff, cumplir el timeout (15 min máximo de Lambda) sumando esperas, y dejar rastro auditable. Todo eso es exactamente lo que un estado `Map` de Step Functions ya hace: concurrencia acotada (8), reintentos declarativos por etapa (3 en transcripción, 2 en resumen), `catch` centralizado que marca la reunión `ERROR`, timeout global y logs por ejecución en CloudWatch.
- **Observabilidad gratis.** Cada ejecución muestra qué tramo falló y cuándo, sin escribir infraestructura de reintentos ni tablas de seguimiento propias.
- **Costo del trade-off:** un servicio más que aprender y pagar (ínfimo a este volumen). A cambio, el pipeline es declarativo y `start-processing` queda como un disparador delgado que valida límites.

### ¿Por qué AppSync/DynamoDB para el tiempo real?

- **La suscripción ya viene con Amplify Data.** `observeQuery` sobre `Meeting` y `Task` actualiza la minuta y el tablero solos: terminas de grabar, la pantalla muestra «Transcribiendo…» y, sin recargar ni hacer polling, aparecen el resumen y las tarjetas. Con REST + polling habría que inventar refrescos y estados de sincronización.
- **Autorización por dueño sin código extra.** `allow.owner()` en los cuatro modelos garantiza que cada usuario solo reciba sus datos por la misma suscripción.
- **Preparado para el MCP.** El servidor MCP escribirá sobre los mismos modelos (`Task`, `Activity` con actor AGENT): como el tablero escucha esos cambios, el trabajo del agente se refleja al instante y muestra `🤖 <agente>`. Esa es exactamente la mitad del diferenciador del producto.
- **Costo del trade-off:** GraphQL/AppSync es menos familiar que REST para muchos equipos y las suscripciones filtran por dueño, no por consultas arbitrarias. A esta escala (tableros personales) es la opción correcta.

### Por qué Voxtral y no Amazon Transcribe

Amazon Transcribe está bloqueado en el plan gratuito de esta cuenta de AWS, así que no era una opción real para la hackathon. Voxtral Small en Bedrock lo reemplaza: acepta el WAV de 30 s, transcribe en español con un prompt literal estricto y cuesta ~USD 0,007 por hora de audio. La separación voz→texto (Voxtral) y texto→minuta (gpt-oss-120b) además permite abaratar cada etapa por separado.

### Elección del modelo de la minuta

Los modelos de Anthropic en esta cuenta exigen completar antes un formulario de caso de uso de Bedrock, así que la minuta no podía depender de uno de ellos para la entrega. Comparamos cinco modelos sobre la misma reunión de prueba: Amazon Nova 2 Lite, Amazon Nova Pro, Qwen3 235B, Mistral Large 3 y gpt-oss-120b (`openai.gpt-oss-120b-1:0`, el modelo open-weight de OpenAI servido por Amazon Bedrock on-demand en `us-east-2`).

- **El ganador fue gpt-oss-120b.** Separó bien a los hablantes por contexto, extrajo las 3 tareas con el responsable correcto, convirtió «el miércoles» a la fecha correcta (2026-12-16; la reunión de prueba fue el sábado 2026-12-12, por eso al mensaje se le suma el día de la semana junto a la fecha) y omitió una frase alucinada por el transcriptor.
- **Los modelos Nova se quedaron atrás:** calcularon mal las fechas relativas y mezclaron hablantes.
- **Hallazgo aplicable a todos:** poner `tasks` antes de `transcript` en el esquema de salida mejoró la extracción de tareas en todos los modelos comparados, porque el modelo decide compromisos y responsables antes de gastar tokens reescribiendo la transcripción completa. Por eso el esquema de `guardar_minuta` ordena título, resumen, decisiones, tareas, hablantes y recién después la transcripción.
- **Costo:** a precio oficial en `us-east-2`, gpt-oss-120b cuesta USD 0,15 por millón de tokens de entrada y USD 0,60 por millón de salida → la minuta de una reunión de una hora ≈ USD 0,005. Sumada la transcripción de Voxtral (~USD 0,007 por hora), el total es ≈ **USD 0,01 por hora de reunión**.
- **Permiso IAM mínimo:** como el modelo se invoca on-demand en `us-east-2` y no por un perfil de inferencia `us.`, el permiso de `summarize-meeting` es solo `arn:aws:bedrock:us-east-2::foundation-model/openai.gpt-oss-120b-1:0`.

**Prueba de punta a punta medida:** reunión ficticia de 39 s con 3 voces; del disparo del pipeline a la minuta lista ≈ 17 s. Tareas generadas: «Conectar el filtro con la API» (Juan, 2026-12-16), «Revisar sensor de la estación» (Pedro, 2026-12-13) y «Preparar el informe para el cliente» (Ana).

## El servidor MCP (en construcción)

Diseño objetivo, todavía no desplegado en el repo:

- **Forma:** una Lambda detrás de Amazon API Gateway, expuesta por HTTPS con **token personal** por usuario. El token identifica al dueño, así que el MCP solo puede leer y escribir datos de ese usuario (misma autorización por dueño que la web).
- **Herramientas:** `listar_proyectos`, `listar_tareas`, `buscar_en_reuniones`, `ver_resumen_reunion`, `actualizar_tarea`, `crear_tarea`, `comentar_tarea`.
- **Efecto visible:** cuando un agente (Claude Code, Cursor, Codex…) llama a `actualizar_tarea`, la Lambda escribe la tarea con `source = AGENT`, actualiza `lastNote` y crea una `Activity` con `actorType = AGENT` y `actorName = <agente>`. El tablero, suscrito vía AppSync, mueve la tarjeta solo y muestra `🤖 <agente> …`.
- **Chat dentro de la web:** reutilizará exactamente estas herramientas (mismo servidor MCP, token de la sesión) para que el agente converse sobre tus reuniones sin salir de la app.

El modelo de datos ya contempla todo este diseño (`Task.source`, `Task.lastNote`, `Activity.actorType`); falta desplegar el servidor MCP y el cliente de chat.
