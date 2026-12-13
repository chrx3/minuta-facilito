# Pitch de Minuta Facilito

Hackathon AWS de Código Facilito · Reto 5: Productividad laboral

- App: https://main.d32v0mfvwuzke0.amplifyapp.com (botón «Entrar con la cuenta demo»)
- Repositorio: https://github.com/chrx3/minuta-facilito (MIT)

---

## En una frase

**Minuta Facilito convierte tus reuniones en tareas revisadas que tú y tus agentes de IA pueden ejecutar.** Grabas desde el navegador, la IA transcribe y redacta la minuta, te propone las tareas, las corriges hablándole a un agente y las apruebas a tu tablero. Desde ahí, Claude Code u otro agente las puede tomar y avanzar en vivo.

## El problema

- Las reuniones terminan y los acuerdos se pierden: nadie recuerda quién quedó en qué ni para cuándo.
- Tomar notas mientras participas distrae, y transcribir una grabación toma más que la reunión misma.
- Las herramientas de notas con IA entregan un resumen, pero el trabajo sigue empezando de cero: alguien tiene que copiar las tareas a otro sistema, y los agentes de IA que ya usamos para trabajar no tienen acceso a lo que se acordó.

## La solución

1. **Grabar sin instalar nada.** Desde el navegador se graba en dos pistas: tu micrófono («Yo») y el audio de la llamada («Ellos»: Zoom, Meet o Teams). El navegador detecta cuándo hay voz y sube solo los tramos hablados, respetando los turnos. También se puede subir un archivo grabado.
2. **Minuta automática.** El texto aparece casi en vivo mientras hablas y, al terminar, llegan el resumen, las decisiones y la transcripción con quién dijo qué: en menos de un minuto para una reunión corta, en unos minutos para una larga. Los nombres se deducen de la conversación («Gracias, Marco»).
3. **Tareas propuestas, no impuestas.** La IA propone tareas con responsable y fecha. Tú decides: editas, descartas o apruebas, y solo las aprobadas llegan a tu tablero.
4. **Un agente de la reunión, por voz.** En la página de la reunión puedes preguntarle cosas («¿qué quedó pendiente?») o darle órdenes dictadas («cambia el responsable de la tercera a Sofía y aprueba las demás»). Lo que dictas aparece como texto para revisarlo antes de enviar.
5. **Tus agentes trabajan el tablero.** Un servidor MCP con token personal deja que Claude Code (o cualquier cliente MCP) liste, cree, actualice y comente tareas, y apruebe o descarte propuestas. El tablero se actualiza en vivo, con la tarjeta firmada por el agente.

## Por qué es distinto

- **Cierra el ciclo completo:** reunión → minuta → tareas revisadas → agente que las ejecuta → avance visible. La mayoría de las apps de notas se queda en el resumen.
- **La persona decide, la IA propone.** Las tareas de una reunión llegan como propuestas: entran al tablero cuando tú las apruebas (o se lo pides a tu agente), y puedes corregirlas hablando, sin formularios.
- **Abierto a tus agentes desde el primer día:** el mismo conjunto de herramientas sirve al asistente de la app y a cualquier agente externo por MCP.
- **Separar «Yo» y «Ellos»** da una transcripción más confiable que adivinar hablantes en una sola pista mezclada.

## Cómo está hecho en AWS

Todo es serverless, en una sola Región (us-east-2):

| Pieza | Servicio |
|---|---|
| Web y despliegue continuo desde GitHub | AWS Amplify Hosting (Gen 2) |
| Usuarios e identidad | Amazon Cognito |
| Audio por bloques (se borra a los 7 días) | Amazon S3 |
| Transcripción en vivo de cada bloque al subirlo | Amazon EventBridge + AWS Lambda |
| Orquestación del procesamiento | AWS Step Functions (transcripción en paralelo + minuta) |
| Transcripción (reunión y dictado) | Amazon Bedrock: Mistral Voxtral Small |
| Minuta, propuestas y agentes | Amazon Bedrock: gpt-oss-120b (Converse con herramientas) |
| Datos y tiempo real | AWS AppSync + Amazon DynamoDB (suscripciones en vivo) |
| Lógica | AWS Lambda (nueve funciones de un solo propósito) |
| Servidor MCP para agentes externos | Amazon API Gateway (HTTP API) + Lambda |
| Infraestructura como código y diagnóstico | Amplify Gen 2 (AWS CDK) · Amazon CloudWatch |

Una restricción que se volvió una decisión de diseño: en la cuenta del reto, Amazon Transcribe y Comprehend estaban bloqueados. Usamos Voxtral en Bedrock para transcribir y un modelo de lenguaje para deducir hablantes y tareas, lo que además sale más barato.

## Costo, límites y seguridad

- **Costo:** alrededor de un centavo de dólar por hora de reunión entre transcripción y minuta. El detalle de la estimación está en el README.
- **Límites anti-abuso:**
  - 10 reuniones procesadas por día;
  - máximo 60 minutos por reunión;
  - 60 mensajes de chat y 40 notas de voz por día;
  - el MCP con throttling de 10 solicitudes por segundo y máximo 5 tokens por usuario.
- **Privacidad:**
  - cada dato está filtrado por dueño en AppSync, y cada usuario solo escribe en su carpeta de S3;
  - el audio se borra a los 7 días;
  - los tokens MCP se guardan solo como hash;
  - la app pide avisar a los participantes antes de grabar.

## Impacto en la productividad

- Elimina el trabajo de escribir la minuta y copiar tareas a mano.
- Reduce los acuerdos olvidados: cada tarea tiene responsable, fecha y origen en la reunión.
- Conecta la reunión con quien ejecuta, sea una persona o un agente de IA, sin cambiar de herramienta.

## Qué sigue

- **App de escritorio nativa** (Rust + Rune): captura el audio del sistema sin compartir pestañas ni instalar drivers, y muestra tus tareas. Ya hay un prototipo en `desktop/`.
- Equipos y proyectos compartidos, integraciones con calendarios, y AgentCore Gateway para exponer las herramientas a más agentes.

---

## Pitch hablado de 60 segundos

> «¿Cuántas veces saliste de una reunión sin saber quién quedó en qué? Minuta Facilito graba tu reunión desde el navegador, separando tu voz de la de los demás. Amazon Bedrock la transcribe y redacta la minuta: resumen, decisiones y tareas con responsable y fecha. Pero no las impone: te las propone, y tú las corriges hablándole a un agente, o las apruebas con un clic. Las aprobadas llegan a tu tablero, y ahí entra lo que ninguna app de notas hace: tus agentes de IA, como Claude Code, se conectan por MCP y las trabajan, y ves la tarjeta moverse sola, firmada por el agente. Todo serverless en AWS, por cerca de un centavo de dólar por hora de reunión. Tus reuniones, por fin, terminan en algo.»

## Preguntas probables del jurado

- **¿Qué pasa con la privacidad de los participantes?** La app pide avisar antes de grabar. El audio vive en S3 solo 7 días y cada usuario ve únicamente sus datos.
- **¿Por qué no Amazon Transcribe?** Estaba bloqueado en la cuenta del reto. Voxtral en Bedrock transcribe bien, cuesta menos y nos dejó todo dentro de Bedrock.
- **¿Cómo distinguen quién habla?** Dos pistas separadas («Yo» y «Ellos») más la deducción de nombres desde la conversación. Si alguien no se nombra, aparece como «Persona 1».
- **¿Qué impide que un agente haga desastres?** Las tareas nuevas de una reunión son propuestas hasta que la persona las aprueba. Cada token MCP es personal y revocable, el endpoint tiene throttling, un agente no puede borrar tareas del tablero y todo cambio queda firmado y registrado como actividad. Además, lo que se dice en una reunión se trata como dato, no como instrucción para el agente.
- **¿Escala?** Es todo serverless: los bloques se transcriben en paralelo con Step Functions y el costo crece con el uso, sin servidores encendidos.

## Nota para el video

Si la reunión de la demo usa voces generadas por IA, dilo en el video («reunión ficticia con voces generadas») y usa solo datos inventados. Al jurado le suma la transparencia, y evita que parezca una reunión real con personas reales.
