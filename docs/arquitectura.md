# Arquitectura de Minuta Facilito

Este documento describe cómo viaja una reunión desde el micrófono hasta el tablero, y por qué cada pieza está donde está. Todo el backend se define en código con Amplify Gen 2 + CDK (`amplify/backend.ts`) y corre en la Región `us-east-2`.

Estado de las piezas:

- **Implementado:** grabación en el navegador, subida a S3, mutación `processMeeting`, pipeline de Step Functions (transcripción en paralelo + minuta), datos en AppSync/DynamoDB, tablero en tiempo real y servidor MCP (Lambda `mcp-server` detrás de una API Gateway HTTP API, con tokens personales emitidos por `issue-api-token`).
- **En construcción:** solo el chat con el agente dentro de la web, que reutilizará las mismas herramientas MCP. Hoy no existe en la app: el agente se conecta desde su propio cliente (Claude Code, Cursor, VS Code…).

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
| `Task` | `projectId`, `meetingId`, `title`, `details`, `status` (TODO / IN_PROGRESS / DONE), `assignee`, `dueDate`, `source` (MEETING / USER / AGENT), `lastNote`, `lastNoteBy` | `source = AGENT` marca las tareas creadas por el MCP; `lastNote` es la última nota visible en la tarjeta y `lastNoteBy` el nombre del agente que la escribió (vacío en notas de personas) |
| `Activity` | `taskId`, `actorType` (USER / AGENT / SYSTEM), `actorName`, `action`, `note` | Historial de cada tarea; las acciones del MCP quedan como `AGENT` con el nombre del token |
| `ApiToken` | `label` (nombre del agente), `tokenHash`, `tokenPreview`, `ownerKey`, `lastUsedAt`, `owner`; índice secundario sobre `tokenHash` | Tokens personales del MCP: **solo se guarda el hash SHA-256**, nunca el token en claro. Autorización `allow.owner().to(['read', 'delete'])`: el dueño solo puede leer y borrar sus registros, no crearlos |

La mutación `processMeeting(meetingId, identityId)` es la única puerta de entrada al pipeline: exige usuario autenticado en el esquema y vuelve a validar dueño y límites en la Lambda antes de tocar S3 o Step Functions.

La mutación `issueApiToken(label)` es la única vía para emitir tokens del MCP: la ejecuta la Lambda `issue-api-token` con el usuario autenticado, genera el token en el servidor (`mf_…`, 24 bytes aleatorios) y persiste solo su hash, junto al `ownerKey` (`<sub>::<username>`) del llamante y una vista previa. Como el modelo `ApiToken` no permite crear registros desde el cliente, ningún usuario puede fabricar un token que apunte a los datos de otra persona. Hay un máximo de 5 tokens por usuario. El token en claro se devuelve una sola vez en la respuesta de la mutación; la página «Agentes» lo muestra en ese momento y no vuelve a mostrarlo.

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
- **Es la puerta del MCP.** El servidor MCP lee y escribe sobre los mismos modelos (`Task`, `Activity` con actor AGENT) vía AppSync, con autorización IAM `allow.resource(mcpServer)`: como el tablero escucha esos cambios por suscripción, el trabajo del agente se refleja al instante y muestra `🤖 <agente>: <nota>`. Escribir directo a DynamoDB rompería ese tiempo real, así que no se hace. Esa es exactamente la mitad del diferenciador del producto.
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
- **Transporte (`mcp-server/handler.ts`).** Streamable HTTP **sin estado**: cada POST lleva un único mensaje JSON-RPC y recibe su respuesta JSON, sin sesiones en el servidor. Soporta `initialize`, `ping`, `tools/list` y `tools/call`; las notificaciones (sin `id`) se responden `202` sin cuerpo. `initialize` negocia la versión de protocolo entre `2025-06-18`, `2025-03-26` y `2024-11-05` (si el cliente pide otra, se responde la más reciente soportada) y devuelve `serverInfo` (`minuta-facilito`, versión 1.0.0), la capacidad `tools` y unas instrucciones para el agente (empezar por `listar_proyectos`/`listar_tareas`, no inventar ids, dejar nota al avanzar una tarea, fechas `AAAA-MM-DD`). Cualquier método que no sea POST devuelve `405` (no hay canal server-initiated ni sesiones que cerrar), y un método JSON-RPC desconocido devuelve el error `-32601`.

### Autenticación por token personal

- **Emisión (`issue-api-token/handler.ts`, `shared/tokens.ts`).** El usuario autenticado crea el token desde la página «Agentes» con el nombre del agente (etiqueta de 1 a 40 caracteres; máximo 5 tokens por usuario). El servidor genera un token `mf_…` (24 bytes aleatorios en base64url), guarda **solo su hash SHA-256** en el modelo `ApiToken` —con el `ownerKey` del llamante, una vista previa `mf_xxx…1234` y la etiqueta— y devuelve el token en claro **una única vez** en la respuesta de la mutación `issueApiToken`. Después nadie puede recuperarlo: la lista de tokens muestra solo la vista previa y el último uso.
- **El modelo no permite fabricar tokens ajenos (`amplify/data/resource.ts`).** `ApiToken` autoriza únicamente `allow.owner().to(['read', 'delete'])`: el dueño puede ver y revocar sus tokens, pero no crearlos ni editarlos desde el cliente. La única puerta de creación es la Lambda de emisión, que fija el `ownerKey` al usuario autenticado; así nadie puede escribir un registro que apunte a los datos de otra persona.
- **Verificación por pedido (`mcp-server/data.ts`).** Sin header `Authorization: Bearer …` válido no hay servicio: el handler busca el hash SHA-256 del token recibido en el índice secundario `tokenHash` de `ApiToken` y obtiene el principal (`ownerKey` = `<sub>::<username>` del dueño, `agentName` = etiqueta del token). Si el token no sirve, responde **`401`** con un error JSON-RPC (`-32001`, «Token inválido o revocado…») y el header **`WWW-Authenticate: Bearer realm="minuta-facilito"`**, antes de ejecutar nada. La verificación se cachea 30 s en memoria de la Lambda, así que un token revocado —su registro se borra desde «Agentes»— deja de servir en **≤ 30 segundos**. El `lastUsedAt` del token se refresca como mucho cada 10 minutos y es lo que muestra la página «Agentes» como último uso.

### Las 9 herramientas

Definidas en `mcp-server/tools.ts`, con anotaciones MCP: las de lectura llevan `readOnlyHint: true` y todas `openWorldHint: false`; las de escritura `readOnlyHint: false` y `destructiveHint: false` (`actualizar_tarea` además `idempotentHint: true`). Los argumentos se validan en el servidor (obligatorios, largos máximos, `estado` entre `TODO`/`IN_PROGRESS`/`DONE`, fechas `AAAA-MM-DD`): un error de validación vuelve como resultado `isError` con un mensaje en español, no como excepción del transporte.

| Herramienta | Acceso | Qué hace |
|---|---|---|
| `listar_proyectos` | Lectura | Proyectos del dueño con el conteo de tareas por estado |
| `listar_reuniones` | Lectura | Reuniones grabadas (de la más reciente a la más antigua), opcionalmente de un proyecto |
| `ver_reunion` | Lectura | Resumen, decisiones y tareas de una reunión; la transcripción solo si `incluirTranscripcion` es verdadera |
| `buscar_en_reuniones` | Lectura | Busca palabras en títulos, resúmenes, decisiones y transcripciones; devuelve las reuniones coincidentes con fragmentos de lo dicho (máx. 10) |
| `listar_tareas` | Lectura | Tareas del tablero con filtros opcionales por proyecto, reunión, estado, responsable y texto (máx. 100) |
| `ver_tarea` | Lectura | Una tarea con detalles, origen e historial de actividad |
| `crear_tarea` | Escritura | Crea una tarea en un proyecto (aparece al instante en el tablero) con `source = AGENT` y, si trae nota, `lastNote`/`lastNoteBy` firmados |
| `actualizar_tarea` | Escritura | Cambia estado, título, detalles, responsable o fecha límite y deja una nota de avance; exige al menos un cambio o una nota |
| `comentar_tarea` | Escritura | Agrega una nota de avance sin cambiar el estado |

Toda lectura y toda escritura va filtrada por el dueño del token: los listados usan el filtro `owner = ownerKey` y los accesos por id (`ver_reunion`, `ver_tarea`, las escrituras) comprueban además que el registro pertenezca al principal; un id ajeno o inexistente se responde como «No existe…». Las escrituras graban también una `Activity` con `actorType = AGENT` y `actorName = <etiqueta del token>`, y firman la nota visible con `lastNoteBy = <etiqueta>`.

### Efecto visible en el tablero

Cuando un agente llama a `crear_tarea`, `actualizar_tarea` o `comentar_tarea`, la escritura entra por AppSync y el tablero —suscrito con `observeQuery`— mueve o agrega la tarjeta sin recargar. Si la tarea trae nota de agente, la tarjeta muestra `🤖 <nombre del agente>: <nota>`, donde la firma es el campo `lastNoteBy` que el MCP completa con la etiqueta del token. Así el trabajo del agente se lee como actividad firmada en el mismo lugar donde la persona mueve sus tarjetas.

### Prueba E2E medida (12 de diciembre de 2026, sandbox, usuario de prueba)

- Token inválido → **`401`** con `WWW-Authenticate: Bearer`.
- `initialize` negoció la versión de protocolo **`2025-06-18`**.
- Las **9 herramientas** respondieron en **280–560 ms**.
- `actualizar_tarea` movió «Revisar sensor de la estación…» a **En progreso** con una nota, y la suscripción del tablero recibió el cambio en vivo firmado como «Claude Code (prueba)».
- `crear_tarea` y `comentar_tarea` también llegaron al tablero por suscripción.
- Los errores de validación (estado inválido, id inexistente) devolvieron `isError` con mensaje en español.

### Decisión técnica: MCP propio en Lambda + HTTP API, por ahora

Se implementó primero un **MCP propio en una Lambda detrás de una API Gateway HTTP API** en lugar de **Amazon Bedrock AgentCore Gateway**:

- **Menos piezas y sin costo fijo.** Una HTTP API + una Lambda on-demand alcanza para exponer 9 herramientas propias con paginación y validación a medida; no hay un gateway administrado que aprovisionar ni pagar por adelantado. AgentCore Gateway queda como evolución natural si mañana hay que gobernar muchas herramientas/MCPs ajenos desde un solo punto (autorización centralizada, observabilidad de invocaciones), pero hoy sería sobreingeniería para un único servidor.
- **Token personal simple.** El dueño crea un token por agente, lo pega como header `Authorization: Bearer …` en su cliente MCP y revoca desde la web. Es el nivel de credencial correcto para tableros personales de un solo dueño.
- **Por qué no OAuth (todavía).** Los clientes MCP aceptan el header `Authorization`, así que el token personal funciona hoy en Claude Code, Cursor y VS Code sin flujo de consentimiento. OAuth con Cognito (registro de cliente, discovery, refresh tokens) es la mejora correcta cuando existan equipos, delegación o agentes de terceros conectándose a cuentas ajenas; mientras el tablero sea personal y lo conecte su propio dueño, el token limitado, revocable y con hash alcanza.

### Limitaciones y seguridad del MCP

- **Solo el hash en DynamoDB.** El token en claro existe una vez, en la respuesta de `issueApiToken`; en la base queda su SHA-256 (más una vista previa no secreta). Un volcado de la tabla no da acceso a ningún agente.
- **Aislamiento por dueño en cada lectura y escritura.** El principal sale del token y se aplica en cada consulta y en cada `get` por id; el agente nunca puede salir del universo de datos de quien creó su token.
- **Throttling.** La HTTP API limita `/mcp` a 10 rps / ráfaga 20 para acotar el daño de un token filtrado o un agente en bucle.
- **Listados por filtro (scan).** Las listas filtradas recorren páginas de DynamoDB y filtran después (hasta 2000 elementos por herramienta): sirve para la escala del demo, pero a futuro hacen falta índices por `owner` para no escanear de más.
- **Revocación en ≤ 30 s.** La caché de autenticación de 30 s en la Lambda retrasa como máximo ese intervalo el efecto de revocar un token.
- **Búsqueda por palabras, sin semántica.** `buscar_en_reuniones` matchea términos (normalizando mayúsculas y acentos) sobre los títulos, resúmenes, decisiones y transcripciones ya cargados en memoria: no resuelve sinónimos ni preguntas conceptuales. Mejora futura: búsqueda semántica con Amazon S3 Vectors o Bedrock Knowledge Bases.
- **Sin OAuth.** Ver la decisión anterior: queda como mejora futura sobre Cognito.

### Lo que falta

El **chat con el agente dentro de la web** sigue en construcción y todavía no está en la app. Cuando exista, reutilizará exactamente estas herramientas con la sesión de la persona (sin token personal), igual que el pipeline reutiliza AppSync: el agente conversará sobre las reuniones y moverá tareas sin salir de Minuta Facilito.
