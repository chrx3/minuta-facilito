# Minuta Facilito

**Tus reuniones se convierten en tareas que tú —y tus agentes de IA— pueden seguir hasta cerrarlas.**

Minuta Facilito es una aplicación web que graba una reunión desde el navegador, transcribe el audio con IA, redacta una minuta (resumen, decisiones, transcripción limpia y tareas con responsable y fecha) y pone esas tareas en un tablero personal que se actualiza en tiempo real. Además, un servidor MCP ya implementado permite que agentes como Claude Code trabajen sobre esas tareas y que el avance se vea en el tablero sin tocarlo a mano. El chat con el agente dentro de la web sigue en construcción.

- **Demo en vivo:** https://main.d32v0mfvwuzke0.amplifyapp.com
- **Video de demostración:** [VIDEO_URL](VIDEO_URL) _(placeholder: reemplaza VIDEO_URL por la URL pública del video antes de entregar)_
- **Repositorio:** https://github.com/chrx3/minuta-facilito
- **Contexto:** hackathon de AWS de Código Facilito, Reto 5 «Productividad laboral» (entrega: 14 de diciembre de 2026). Región AWS: `us-east-2`.

## El problema

Las reuniones de trabajo generan acuerdos, pero esos acuerdos suelen quedarse en la memoria de quienes asistieron o en notas dispersas. Al día siguiente nadie recuerda con certeza quién asumió cada tarea ni para cuándo era. Tomar notas mientras se participa en la conversación distrae, y transcribir a mano una grabación toma más tiempo que la propia reunión.

## La solución

- **Graba desde el navegador, en dos pistas.** La pista «Yo» es tu micrófono y la pista «Ellos» es el audio del sistema (la ventana de Zoom, Meet o Teams vía `getDisplayMedia`). También puedes subir un archivo de audio o video. No hace falta instalar nada.
- **La IA transcribe y redacta la minuta.** Mistral Voxtral Small en Amazon Bedrock convierte cada tramo de audio en texto, en paralelo. Después, gpt-oss-120b (`openai.gpt-oss-120b-1:0`, el modelo open-weight de OpenAI servido por Amazon Bedrock on-demand en `us-east-2`) ordena el diálogo, separa a las personas de la pista «Ellos» por contexto, corrige errores evidentes y produce: resumen, decisiones, transcripción limpia con hablantes inferidos y tareas con responsable y fecha límite.
- **Las tareas van directo a tu tablero.** Cada tarea acordada aparece en un tablero personal organizado por proyecto, con columnas Pendiente / En progreso / Hecho, y se actualiza en tiempo real sin recargar la página.
- **Un ciclo cerrado con agentes de IA (ya implementado).** Un servidor MCP (Model Context Protocol) en Lambda detrás de una API Gateway HTTP API, con token personal por usuario, permite que agentes como Claude Code, Cursor o Codex consulten tus proyectos, reuniones y tareas, creen y actualicen tareas y dejen notas de avance. Cuando un agente trabaja, el tablero se actualiza solo y muestra la nota con el formato `🤖 <nombre del agente>: …` (el nombre es la etiqueta del token). Así, la reunión deja de ser un documento muerto: se convierte en trabajo que un agente puede ejecutar y cuyo avance tú ves.
- **Chat con el agente dentro de la web (en construcción).** Un asistente en la propia app usará las mismas herramientas MCP para responder sobre tus reuniones y mover tareas conversando. Todavía no está en la web: hoy el agente se conecta desde su propio cliente (Claude Code, Cursor, VS Code…).
- **Costo por reunión casi cero.** La transcripción cuesta ~USD 0,007 por hora de audio y la minuta ~USD 0,005 por reunión de una hora, unos **USD 0,01 por hora de reunión** en total (ver [Costos y controles](#costos-y-controles)). El audio se borra solo a los 7 días.

## Demo

- Aplicación desplegada: https://main.d32v0mfvwuzke0.amplifyapp.com
- Video (máx. 4:30): [VIDEO_URL](VIDEO_URL)
- Guion del video: [`docs/guion-video.md`](docs/guion-video.md)

> Usa solo datos de prueba en la demo pública y avisa a los participantes antes de grabar.

## Arquitectura

Todo corre en la Región `us-east-2`. El flujo completo es: grabación en el navegador → audio en S3 → API de Amplify Data → Lambda que inicia el pipeline → Step Functions transcribe en paralelo → Lambda redacta la minuta → AppSync/DynamoDB alimentan el tablero en tiempo real. En paralelo, el agente MCP entra por la API Gateway HTTP API → Lambda `mcp-server` → AppSync (autorización IAM `allow.resource`) → DynamoDB. Las escrituras del MCP pasan por AppSync a propósito —no escriben DynamoDB directo— para que las suscripciones del tablero reciban el cambio en vivo.

**Prueba de punta a punta medida:** con una reunión ficticia de 39 s y 3 voces, del disparo del pipeline a la minuta lista pasaron ≈ 17 s. Las tareas generadas fueron «Conectar el filtro con la API» (Juan, 2026-12-16), «Revisar sensor de la estación» (Pedro, 2026-12-13) y «Preparar el informe para el cliente» (Ana).

**Prueba E2E del MCP medida (12 de diciembre de 2026, sandbox, usuario de prueba):** un token inválido recibió `401`; `initialize` negoció la versión de protocolo `2025-06-18`; las 9 herramientas respondieron en 280–560 ms; `actualizar_tarea` movió «Revisar sensor de la estación…» a En progreso con una nota y la suscripción del tablero recibió el cambio en vivo firmado como «Claude Code (prueba)»; `crear_tarea` y `comentar_tarea` también llegaron por suscripción; y los errores de validación (estado inválido, id inexistente) devolvieron `isError` con un mensaje en español. El detalle está en [`docs/arquitectura.md`](docs/arquitectura.md).

```mermaid
flowchart LR
    subgraph Navegador["Navegador · React + Vite + Amplify"]
        REC["Grabadora: dos pistas Yo / Ellos<br/>tramos WAV de 30 s, 16 kHz mono<br/>omite silencios"]
        UI["Tablero personal por proyectos<br/>Pendiente · En progreso · Hecho"]
        REC -->|"sube tramos mientras graba"| S3
        REC -->|"mutación processMeeting"| APPSYNC
        APPSYNC -.->|"suscripción en tiempo real"| UI
    end

    subgraph AWS["AWS · us-east-2 · Amplify Gen 2"]
        S3[("Amazon S3<br/>audio por carpeta de identidad<br/>expira a los 7 días")]
        APPSYNC["AWS AppSync + Amazon DynamoDB<br/>datos y suscripciones en tiempo real<br/>autorización por dueño"]
        COG["Amazon Cognito<br/>login con correo"]
        START["Lambda start-processing<br/>valida límites y lista el audio"]
        SFN["AWS Step Functions<br/>orchestra el pipeline"]
        TRANS["Lambda transcribe-chunk<br/>×N en paralelo, máx. 8 a la vez"]
        SUM["Lambda summarize-meeting<br/>redacta la minuta y crea las tareas"]
        BED1["Amazon Bedrock<br/>Mistral Voxtral Small<br/>voz a texto"]
        BED2["Amazon Bedrock<br/>gpt-oss-120b<br/>minuta y tareas"]
        HOST["AWS Amplify Hosting<br/>URL pública + CI/CD desde GitHub"]
        CW["Amazon CloudWatch<br/>logs del pipeline"]
        S3 --> START
        APPSYNC --> START
        START -->|"inicia ejecución"| SFN
        SFN --> TRANS
        TRANS -->|"lee el tramo"| S3
        TRANS --> BED1
        SFN --> SUM
        SUM --> BED2
        SUM -->|"guarda minuta y tareas"| APPSYNC
        HOST -->|"sirve la web"| Navegador
        SFN -.-> CW
    end

    subgraph Agentes["Agentes de IA · servidor MCP ya implementado"]
        GW["Amazon API Gateway · HTTP API<br/>minuta-facilito-mcp · ruta /mcp<br/>throttling 10 rps / ráfaga 20"]
        MCP["Lambda mcp-server<br/>Streamable HTTP sin estado · JSON-RPC<br/>con token personal (solo se guarda el hash)<br/>listar_proyectos · listar_reuniones · ver_reunion<br/>buscar_en_reuniones · listar_tareas · ver_tarea<br/>crear_tarea · actualizar_tarea · comentar_tarea"]
        AG["Claude Code · Cursor · VS Code · Codex<br/>(cliente MCP externo)<br/>chat dentro de la web: en construcción"]
        AG -->|"POST /mcp · Authorization: Bearer …"| GW
        GW --> MCP
        MCP -->|"lee y escribe vía AppSync<br/>(IAM allow.resource); las suscripciones<br/>del tablero reciben el cambio"| APPSYNC
    end
    MCP -.->|"el tablero muestra 🤖 agente"| UI
```

Detalle del pipeline y decisiones técnicas: [`docs/arquitectura.md`](docs/arquitectura.md).

### Servicios de AWS usados

| Servicio de AWS | Para qué | Por qué este y no otro |
|---|---|---|
| AWS Amplify Hosting | Publica la web en una URL pública y despliega frontend + backend desde GitHub en cada push | Cero infraestructura de hosting que mantener; el repo ya define todo el backend en código (`amplify.yml` + Amplify Gen 2) |
| Amazon Cognito | Login de usuarios con correo; cada identidad tiene su propia carpeta de audio | Autenticación administrada integrada con Amplify; evita guardar contraseñas y emitir tokens propios |
| AWS AppSync + Amazon DynamoDB (vía Amplify Data) | Modelos Project, Meeting, Task, Activity y ApiToken; suscripciones en tiempo real a la UI. También es la vía por la que el MCP lee y escribe (autorización IAM `allow.resource`) | El tablero y la pantalla de minuta se actualizan solos vía `observeQuery`; GraphQL con autorización por dueño (`allow.owner()`) sin escribir resolvers a mano. Escribir vía AppSync —y no directo a DynamoDB— hace que el trabajo del agente se vea en vivo en el tablero |
| Amazon S3 | Almacena los tramos WAV de audio, separados por identidad de Cognito | Barato, duradero y con ciclo de vida nativo: el audio se borra a los 7 días sin código extra |
| AWS Lambda (`start-processing`, `transcribe-chunk`, `summarize-meeting`, `issue-api-token`, `mcp-server`) | Valida y arranca el proceso; transcribe un tramo; redacta la minuta con Bedrock; emite los tokens personales del MCP; y sirve el servidor MCP | Funciones cortas y de un solo propósito, escalan con el número de tramos y solo se paga por invocación |
| AWS Step Functions | Orquesta el pipeline: Map en paralelo para transcribir, reintentos por etapa y manejo de errores centralizado | Una sola Lambda debería esperar a terminar de transcribir N tramos, con timeouts y reintentos hechos a mano; la máquina de estados lo hace declarativo y observable |
| Amazon Bedrock — Mistral Voxtral Small | Transcribe cada tramo de 30 s (voz a texto) | Acepta audio WAV directamente y cuesta ~USD 0,007/hora. Amazon Transcribe está bloqueado en el plan gratuito de esta cuenta, así que Voxtral reemplaza esa pieza y además separa el costo fijo de la transcripción del costo de redacción |
| Amazon Bedrock — gpt-oss-120b (`openai.gpt-oss-120b-1:0`, on-demand en `us-east-2`, sin perfil de inferencia `us.`) | Redacta la minuta estructurada: resumen, decisiones, hablantes por contexto, transcripción limpia y tareas | Modelo open-weight de OpenAI servido por Bedrock on-demand en `us-east-2`. Se invoca vía Converse con temperatura 0 y `reasoning_effort: 'high'`, y la salida estructurada se fuerza con la herramienta `guardar_minuta` (con `tasks` antes de `transcript` en el esquema). Fue el mejor de los modelos probados separando hablantes, extrayendo tareas y resolviendo fechas relativas (ver [`docs/arquitectura.md`](docs/arquitectura.md)) |
| Amazon API Gateway (HTTP API) + Lambda `mcp-server` | Expone el servidor MCP ya implementado: HTTP API `minuta-facilito-mcp`, ruta `/mcp`, con CORS y throttling de 10 rps / ráfaga 20. La URL sale como `custom.mcpUrl` de Amplify | API Gateway da una URL HTTPS pública sin servidor permanente y la Lambda MCP (Streamable HTTP sin estado) reutiliza la misma capa AppSync/DynamoDB, así el tablero ve los cambios del agente en vivo. Se prefirió este MCP propio a AgentCore Gateway por ahora: menos piezas, sin costo fijo y token personal simple (ver [`docs/arquitectura.md`](docs/arquitectura.md)) |
| AWS Budgets | **(Control de cuenta)** Alertas de gasto | Avisa antes de que un error de configuración se convierta en factura; complementa los límites duros dentro de la app (10 reuniones/día, 60 min por reunión) |
| Amazon CloudWatch | Logs de las Lambdas y de la máquina de estados (solo errores, retención 1 mes) | Diagnóstico del pipeline sin exponer el audio ni las transcripciones en los logs |

> Nota sobre el estado del MCP: el servidor MCP (API Gateway HTTP API + Lambda `mcp-server` + token personal) **ya está implementado y probado de punta a punta** (ver la prueba E2E de arriba). Lo que sigue **en construcción** es solo el chat con el agente dentro de la web, que todavía no existe: hoy el agente se conecta desde su propio cliente. El modelo de datos refleja el trabajo de agentes: `Task.source = AGENT`, `Task.lastNote` / `Task.lastNoteBy` (el nombre del agente que escribió la nota) y `Activity` con actor `USER`/`AGENT`/`SYSTEM`; el tablero muestra `🤖 <nombre del agente>: <nota>` en la tarjeta cuando una tarea trae una nota de agente.

## Conectar tu agente (MCP)

El servidor MCP está implementado y cualquier cliente compatible con MCP por HTTP puede conectarse con un token personal. El chat dentro de la web todavía está en construcción, así que hoy el agente vive en tu propio cliente (Claude Code, Cursor, VS Code…).

1. **Crea un token en la página «Agentes».** Con la sesión iniciada, abre **Agentes**, escribe el nombre del agente (por ejemplo `Claude Code` — ese nombre es el que firmará sus notas en el tablero) y pulsa **Crear token**. El token (`mf_…`) se genera en el servidor y **se muestra una sola vez**: cópialo en el momento. Solo se guarda su hash SHA-256 en DynamoDB; en la lista de tokens activos verás apenas una vista previa (`mf_xxx…1234`) y el último uso.
2. **Conecta el cliente.** La misma página te muestra el bloque listo para copiar. Para Claude Code:

   ```bash
   claude mcp add --transport http minuta-facilito <URL> --header "Authorization: Bearer <token>"
   ```

   `<URL>` es el endpoint MCP que la página muestra en ese momento (no hay una URL fija para copiar de aquí) y `<token>` es el que acabas de crear. Para Cursor, VS Code y otros clientes MCP, la página también muestra el JSON equivalente (`mcpServers` → `minuta-facilito`, con `type: http`, la misma URL y el header `Authorization: Bearer <token>`).
3. **Pídele trabajo a tu agente, en español.** Por ejemplo:

   - «¿Qué tareas tengo pendientes del proyecto X?» → el agente usa `listar_tareas` (y `listar_proyectos` para ubicar el proyecto).
   - «Busca qué se dijo del sensor» → `buscar_en_reuniones` encuentra los fragmentos; con `ver_reunion` abre el resumen, las decisiones y, si hace falta, la transcripción.
   - «Trabaja en la tarea Y y ve dejando notas» → el agente la mueve a En progreso con `actualizar_tarea`, deja avances con `comentar_tarea` y, al terminar, la marca Hecho. Cada nota aparece en tu tablero en tiempo real como `🤖 <nombre del agente>: …`.

4. **Revoca cuando quieras.** En **Agentes** puedes revocar un token (botón **Revocar**). El registro se borra y el token deja de servir en ≤ 30 segundos (ver «Seguridad y privacidad»). Puedes tener hasta 5 tokens por usuario, uno por agente.

El servidor expone 9 herramientas: `listar_proyectos`, `listar_reuniones`, `ver_reunion`, `buscar_en_reuniones`, `listar_tareas`, `ver_tarea`, `crear_tarea`, `actualizar_tarea` y `comentar_tarea`. Las seis primeras son de solo lectura (`readOnlyHint`); las de escritura dejan una nota firmada con el nombre del agente y una actividad en el historial de la tarea.

## Casos de uso

Cinco escenarios concretos —equipo de desarrollo con agente que toma tareas, consultora ambiental con clientes, estudiantes en trabajo grupal, freelancer multiproyecto y reuniones presenciales solo con micrófono— con contexto, flujo paso a paso y beneficio:

👉 [`docs/casos-de-uso.md`](docs/casos-de-uso.md)

En resumen: cualquier equipo que se reúne para acordar trabajo deja de depender de la memoria. La reunión se graba, la minuta queda escrita con responsables y fechas, y las tareas quedan visibles en un tablero y ejecutables por agentes de IA vía MCP.

## Costos y controles

Precios oficiales de referencia en `us-east-2`:

- **Transcripción:** Mistral Voxtral Small → **~USD 0,007 por hora de audio**.
- **Minuta:** gpt-oss-120b (`openai.gpt-oss-120b-1:0`, on-demand en `us-east-2`), USD 0,15 por millón de tokens de entrada y USD 0,60 por millón de salida → **~USD 0,005 por reunión de una hora**.
- **Total:** ≈ **USD 0,01 por hora de reunión** (transcripción + minuta).
- **Resto del pipeline:** Lambda, Step Functions, DynamoDB y S3 quedan dentro del uso gratuito para el volumen de una demo.

Controles de costo y abuso, aplicados del lado del servidor:

- **Máximo 10 reuniones procesadas por día por usuario** (validado en `start-processing` antes de lanzar el pipeline; las reuniones en estado `RECORDING` no cuentan).
- **Máximo 60 minutos por reunión** (máx. 240 tramos: 60 min × 2 pistas; la grabadora se detiene sola a los 60 min).
- **Los tramos en silencio no se procesan:** el navegador detecta silencio por RMS y ni siquiera sube esos tramos.
- **El audio expira a los 7 días** por regla de ciclo de vida de S3 sobre el prefijo `meetings/`.
- **Alertas de presupuesto** con AWS Budgets en la cuenta (configuración de cuenta, no del backend).
- **Timeout del pipeline de 15 minutos** y concurrencia máxima de 8 transcripciones en paralelo, acotada en Step Functions.

## Seguridad y privacidad

- **Datos solo de prueba en la demo.** La propia app avisa antes de grabar: «Avisa a los participantes antes de grabar. No grabes datos sensibles». No subas audio real de clientes, pacientes ni temas confidenciales mientras esto sea una demo.
- **Autorización por dueño en los datos.** Project, Meeting, Task y Activity usan `allow.owner()`: cada usuario solo ve y modifica sus propios registros. La mutación `processMeeting` exige usuario autenticado y, además, la Lambda `start-processing` verifica que la reunión pertenezca al llamante (`owner` empieza con su `sub`) antes de procesarla.
- **Tokens MCP: solo se guarda el hash.** El token personal (`mf_…`) se genera en el servidor, se muestra una sola vez al crearlo y en DynamoDB queda únicamente su hash SHA-256 (índice secundario `tokenHash`); la página solo vuelve a mostrar una vista previa. Máximo 5 tokens por usuario. El modelo `ApiToken` solo permite al dueño leer y borrar sus registros (`allow.owner().to(['read', 'delete'])`): nadie puede crear por su cuenta un registro de token que apunte a datos ajenos, porque la única vía de emisión es la mutación `issueApiToken`, ejecutada por la Lambda `issue-api-token` para el usuario autenticado.
- **Aislamiento por dueño también en el MCP.** Cada lectura y cada escritura del servidor MCP está filtrada por el dueño del token (`ownerKey`): un agente solo ve y modifica los datos de quien creó su token, sin excepción. Un token inválido o revocado recibe `401` con `WWW-Authenticate: Bearer`, y la revocación es efectiva en ≤ 30 segundos (caché de autenticación de 30 s en la Lambda).
- **Throttling en el endpoint MCP.** La HTTP API limita la ruta `/mcp` a 10 rps con ráfaga de 20, para que un token filtrado o un agente en bucle no dispare costos.
- **Audio aislado por carpeta de identidad.** Los tramos solo se escriben bajo `meetings/{identityId}/{meetingId}/…`, con acceso de Storage limitado a la identidad dueña (`allow.entity('identity')`). Nadie puede listar el audio de otro usuario desde la app.
- **Expiración automática del audio.** Regla de ciclo de vida de S3: todo lo que entra en `meetings/` se borra a los 7 días. La minuta y las tareas (texto) permanecen en DynamoDB bajo control del dueño.
- **Permisos mínimos en Bedrock.** Cada Lambda solo puede invocar el modelo exacto que usa: `transcribe-chunk` solo el ARN de Voxtral Small en la Región; `summarize-meeting` solo `arn:aws:bedrock:us-east-2::foundation-model/openai.gpt-oss-120b-1:0` (on-demand en `us-east-2`, sin perfil de inferencia `us.`). Sin permisos de Bedrock amplios ni de otros servicios de IA.
- **Acceso acotado a S3 por función.** `transcribe-chunk` solo lee `meetings/*`; `start-processing` solo lista el bucket bajo ese prefijo y solo puede iniciar la máquina de estados.
- **Sin secretos en el repo.** Las credenciales van en el perfil de AWS local / en el entorno de Amplify; el backend se despliega por código (CDK) sin claves versionadas.

## Cómo ejecutarlo localmente

Requisitos:

- **Node.js 22** (es la versión que usa `amplify.yml` en CI).
- **Cuenta AWS con un perfil configurado** (CLI de AWS o `aws configure`) en la Región `us-east-2`.
- **Acceso en Amazon Bedrock a dos modelos** en `us-east-2`: Mistral Voxtral Small (`mistral.voxtral-small-24b-2507`) y gpt-oss-120b (`openai.gpt-oss-120b-1:0`, on-demand en `us-east-2`, sin perfil de inferencia `us.`). Sin este acceso, la transcripción y la minuta no pueden ejecutarse.

```bash
git clone https://github.com/chrx3/minuta-facilito.git
cd minuta-facilito

npm install

# Backend efímero de desarrollo en tu cuenta AWS (se destruye al salir):
npx ampx sandbox --profile <tu-perfil-aws>

# En otra terminal, la web de desarrollo (Vite):
npm run dev
```

El sandbox crea un backend desechable (Cognito, AppSync, DynamoDB, S3, Lambdas —incluidos `issue-api-token` y `mcp-server`—, la API Gateway HTTP API del MCP, Step Functions y permisos de Bedrock) y escribe la configuración que la web necesita para conectarse, incluida la URL pública del endpoint MCP. Cuando terminas, `ampx sandbox` elimina esos recursos.

Otros comandos disponibles (`package.json`): `npm run build` (TypeScript + Vite), `npm run lint` (oxlint), `npm run preview`.

## Despliegue en Amplify Hosting

El despliegue está definido en [`amplify.yml`](amplify.yml):

1. Conectas el repositorio de GitHub a AWS Amplify Hosting (rama `main`, que corresponde a la URL `main.d32v0mfvwuzke0.amplifyapp.com`).
2. En la fase *backend*, Amplify instala Node 22, corre `npm install` (no `npm ci`: el `package-lock` trae dependencias empaquetadas de `@aws-amplify/data-construct` que `npm ci` rechaza) y despliega el backend con `npx ampx pipeline-deploy --branch $AWS_BRANCH --app-id $AWS_APP_ID`.
3. En la fase *frontend*, corre `npm run build` y publica el contenido de `dist/`.
4. Cada push a la rama conectada vuelve a desplegar frontend y backend con CI/CD de Amplify.

## Compatibilidad de navegadores

La grabación de «Ellos» depende de que el navegador devuelva audio desde `getDisplayMedia`. Hoy esa captura solo funciona en Chrome/Edge; el resto de navegadores puede grabar el micrófono o subir un archivo.

| Navegador | Yo (micrófono) | Ellos (audio del sistema) | Subir archivo de audio/video |
|---|---|---|---|
| Chrome (Windows / macOS) | ✅ | ✅ (Zoom, Meet, Teams…) | ✅ |
| Microsoft Edge (Windows / macOS) | ✅ | ✅ | ✅ |
| Firefox | ✅ | ❌ (no devuelve audio del sistema) | ✅ |
| Safari | ✅ | ❌ (no devuelve audio del sistema) | ✅ |

En Chrome/Edge, el diálogo de compartir pantalla debe tener activada la opción **«Compartir audio»**; si no, la app lo detecta y lo explica en pantalla. Si se deja de compartir el audio del sistema a mitad de grabación, la grabadora sigue solo con el micrófono y avisa.

## Estructura del repositorio

```text
minuta-facilito/
├── amplify.yml                  # Build de Amplify Hosting (Node 22, pipeline-deploy + Vite)
├── package.json                 # Scripts: dev, build, lint, preview
├── amplify/
│   ├── backend.ts               # Pipeline Step Functions, ciclo de vida S3 (7 días), permisos Bedrock, API Gateway HTTP API del MCP (/mcp)
│   ├── auth/resource.ts         # Cognito: login con correo
│   ├── data/resource.ts         # Esquema AppSync: Project, Meeting, Task, Activity, ApiToken + processMeeting e issueApiToken
│   ├── storage/resource.ts      # S3: audio bajo meetings/{identityId}/…
│   └── functions/
│       ├── shared/models.ts         # IDs de modelos Bedrock y límites (10/día, 60 min)
│       ├── shared/tokens.ts         # Tokens personales del MCP: prefijo mf_, generación y hash SHA-256
│       ├── start-processing/        # Valida límites y arranca Step Functions
│       ├── transcribe-chunk/        # Transcribe UN tramo con Voxtral
│       ├── summarize-meeting/       # Redacta la minuta con gpt-oss-120b y crea las tareas
│       ├── issue-api-token/         # Emite el token de un agente (solo se guarda el hash); máx. 5 por usuario
│       └── mcp-server/              # Servidor MCP: transporte Streamable HTTP sin estado + 9 herramientas
├── src/
│   ├── lib/
│   │   ├── audio.ts             # Grabadora 16 kHz mono, tramos de 30 s, detección de silencio, WAV
│   │   └── client.ts            # Cliente de datos de Amplify y columnas del tablero
│   └── components/
│       ├── RecorderPanel.tsx    # Grabador / subida de archivo y disparo del procesamiento
│       ├── ProjectsView.tsx     # Lista y alta de proyectos
│       ├── ProjectView.tsx      # Reuniones de un proyecto
│       ├── MeetingView.tsx      # Minuta: resumen, decisiones, tareas y transcripción
│       ├── BoardView.tsx        # Tablero personal en tiempo real (notas de agente: 🤖 <agente>: …)
│       └── AgentsView.tsx       # Página Agentes: crear/revocar tokens MCP y copiar la configuración
└── docs/
    ├── arquitectura.md          # Diagrama de secuencia y decisiones técnicas
    ├── casos-de-uso.md          # Escenarios de uso paso a paso
    └── guion-video.md           # Guion (máx. 4:30) del video de la demo
```

## Limitaciones conocidas y próximos pasos

**Limitaciones actuales (transparentes, a propósito):**

- **Sin diarización real dentro de la pista «Ellos».** Todas las demás personas llegan mezcladas en una sola pista; gpt-oss-120b las separa por contexto (nombres, respuestas, presentaciones) y puede equivocarse. Nunca se le pide a Voxtral que separe hablantes: en las pruebas inventaba frases, así que esa separación se delegó al modelo de lenguaje, que trabaja sobre texto ya transcrito.
- **Voxtral puede alucinar en tramos muy cortos o con voz sintética.** Se mitiga omitiendo silencios (el navegador ni siquiera sube los tramos en silencio) y pidiendo al modelo de la minuta que descarte los fragmentos sin relación con la conversación.
- **Tablero personal, sin equipos.** No hay invitación ni proyectos compartidos: cada usuario ve solo lo suyo (`allow.owner()`), y el agente conectado con su token ve exactamente lo mismo: solo los datos del dueño del token. Desde la web solo se mueve el estado de las tareas; crear tareas a mano en la web no existe todavía (sí vía MCP, con `crear_tarea`).
- **El servidor MCP ya está implementado; el chat dentro de la web no.** Las 9 herramientas, la emisión de tokens y la revocación funcionan (ver «Conectar tu agente (MCP)»). Lo que falta es el chat con el agente dentro de la propia app.
- **Listados del MCP por filtro (scan).** Las lecturas filtradas por dueño/proyecto recorren las páginas y filtran en memoria: alcanza y sobra para la escala de la demo, pero a futuro hacen falta índices por dueño (`owner`) para no escanear de más.
- **Revocación efectiva en ≤ 30 segundos.** La autenticación del MCP cachea el token 30 s en la Lambda: un token revocado deja de responder como tarde a los 30 segundos, no al instante.
- **Búsqueda por palabras, sin semántica.** `buscar_en_reuniones` busca términos en títulos, resúmenes, decisiones y transcripciones (sin distinguir mayúsculas ni acentos). No entiende sinónimos ni preguntas conceptuales: la búsqueda semántica con S3 Vectors o Bedrock Knowledge Bases queda como mejora.
- **Sin OAuth (todavía).** El MCP se autentica con token personal en el header `Authorization: Bearer …`, que es lo que aceptan los clientes MCP. OAuth con Cognito es una mejora futura.
- **Límites duros de demo:** 60 minutos por reunión (la grabadora se detiene sola), 10 reuniones procesadas por día por usuario y tramos de menos de 1 segundo o en silencio que se descartan.
- **Audio del sistema solo en Chrome/Edge** (ver tabla de compatibilidad). Un archivo subido se trata como una sola pista mezclada («Ellos»).

**Próximos pasos:**

1. **Chat con el agente dentro de la web**, reutilizando las mismas 9 herramientas MCP (`listar_proyectos`, `listar_reuniones`, `ver_reunion`, `buscar_en_reuniones`, `listar_tareas`, `ver_tarea`, `crear_tarea`, `actualizar_tarea`, `comentar_tarea`) con la sesión de la persona, sin token personal.
2. **Endurecer el acceso del MCP:** OAuth con Cognito en lugar del token personal simple, e índices por dueño (`owner`) para dejar de resolver los listados por filtro/scan.
3. **Evolucionar el MCP a Amazon Bedrock AgentCore Gateway** cuando haga falta gestión centralizada de herramientas; por ahora el MCP propio en Lambda + HTTP API alcanza con menos piezas y sin costo fijo.
4. **Diarización real de hablantes** dentro de la pista «Ellos» (identificación de voces por tramo) para no depender solo del contexto textual.
5. **Búsqueda semántica de reuniones** (Amazon S3 Vectors o Bedrock Knowledge Bases), para preguntar «¿qué decidimos sobre el sensor del norte?» y encontrar el fragmento exacto, más allá de la búsqueda por palabras actual.
6. **Integraciones de salida:** crear issues en GitHub y avisar en Slack cuando una tarea nace, cambia de estado o vence.
7. **App de escritorio en Rust** para capturar el audio del sistema también en Firefox/Safari y en aplicaciones que no se comparten por navegador.
8. **Equipos con invitación:** proyectos compartidos con roles, para que la minuta y el tablero dejen de ser personales.

## Licencia

MIT — úsala, modifícala y compártela.
