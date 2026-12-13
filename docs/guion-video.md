# Guion del video de Minuta Facilito

**Video final:** https://youtu.be/hr60H-Go8ug · **Duración:** 4:12 (límite de la hackathon: 5:00)

Enfoque: **«Una frase, de la voz al tablero»**. Seguimos una frase real de una reunión, «Eso lo hago yo… antes del viernes», desde que se dice hasta que es una tarea en el tablero que también mueve un agente de IA.

Cómo se hizo: narración con voz propia (limpiada con Adobe Enhance), grabaciones de pantalla de la app en producción y animaciones hechas en HTML con [HyperFrames](https://hyperframes.heygen.com). Todos los datos que aparecen son de prueba.

---

## 0:00 · La frase

**En pantalla:** se escucha a Valentina en la reunión real y su frase se escribe en pantalla.

> *Valentina:* «Eso lo hago yo. Cargo el menú completo con fotos y precios en la plataforma antes del viernes.»
>
> En todas las reuniones se dice una frase así. La pregunta es: ¿quién se acuerda de ella el viernes?

## 0:14 · El problema y la idea

**En pantalla:** notas a medias, correos y chats; aparece Minuta Facilito.

> Tomamos notas a medias, la minuta nunca llega y las tareas se pierden entre chats. Por eso creamos Minuta Facilito: tú hablas en tu reunión y sales con las tareas en tu tablero.

## 0:25 · Empezar a grabar

**En pantalla:** inicio de sesión, el proyecto y «Grabar», con los medidores de las dos pistas.

> Entro, abro mi proyecto y aprieto grabar. Como esta reunión con Valentina es en línea, también capturo el audio de la pestaña: mi voz y la de los demás quedan en pistas separadas, para saber quién dijo qué.

## 0:41 · Transcripción en vivo

**En pantalla:** el texto de la reunión apareciendo mientras se habla.

> Mientras hablamos, cada turno se transcribe con Voxtral, en Amazon Bedrock, y aparece en vivo en la pantalla. Y si necesito revisar otra cosa, puedo moverme por la app: la grabación sigue en segundo plano.

## 0:59 · La minuta

**En pantalla:** «Terminar», la minuta generándose y la tarea de Valentina destacada.

> Termino la reunión y, en menos de un minuto, tengo la minuta: un resumen, las decisiones —PediFácil y el lanzamiento el cuatro de enero— y cada compromiso convertido en tarea, con su responsable y una fecha real. La frase de Valentina ya es una tarea: «Subir el menú», a su nombre, para el viernes dieciocho.

## 1:22 · La IA sugiere, tú decides

**En pantalla:** aceptar las tareas propuestas y llegar al tablero.

> Ninguna tarea entra sola: llegan como propuestas y yo decido cuáles acepto. La IA sugiere; la persona decide. Las acepto, y ya están en mi tablero, junto con las de mis otros proyectos.

## 1:34 · Escuchar, compartir, preguntar

**En pantalla:** escuchar la minuta, el menú Compartir y una pregunta al asistente.

> También puedo escuchar la minuta con Amazon Polly si voy en camino, compartirla o llevarla a otra IA. Y si se me olvida un detalle, le pregunto directamente a la reunión.

## 1:47 · Tus agentes también (MCP)

**En pantalla:** la página Agentes (herramientas, token y endpoint) y después Claude Code moviendo la tarjeta por MCP.

> Y aquí está lo distinto: las tareas no son solo para personas. Minuta Facilito tiene un servidor MCP, así que tus agentes de IA, como Claude o Cursor, pueden leer tus tareas, crearlas, comentarlas y moverlas, con un token personal. Le pido a Claude que pase el menú a «En progreso»… y la tarjeta se mueve en vivo en el tablero, firmada por el agente.

## 2:15 · Por dentro: la arquitectura en AWS

**En pantalla:** el diagrama se arma en tres filas, cada servicio aparece cuando se nombra.

> **Mientras hablas.** Por dentro, todo es serverless en AWS. La app vive en Amplify y las cuentas en Cognito. Mientras hablas, el navegador sube el audio a S3 en bloques. EventBridge detecta cada bloque y una Lambda lo transcribe con Voxtral en Amazon Bedrock: por eso ves la transcripción en vivo.
>
> **Al terminar.** Al terminar, Step Functions transcribe en paralelo lo que falte, y luego gpt-oss, también en Bedrock, escribe la minuta. Lo elegí después de comparar cinco modelos con la misma reunión: fue el que mejor separó a las personas y resolvió las fechas.
>
> **Después.** Los datos viven en DynamoDB y llegan en tiempo real con AppSync al tablero. El asistente usa la API Converse de Bedrock con herramientas, las mismas que expone el servidor MCP detrás de API Gateway. Amazon Polly lee la minuta en voz alta. Cada Lambda tiene permiso solo para el modelo que usa, y si nadie graba, no hay ningún servidor encendido.

## 3:16 · Cómo lo construí con IA

**En pantalla:** la cuenta de AWS conectada a Claude Code con el AWS MCP Server y las AWS Agent Skills; qué servicios entraban en el plan gratuito (Transcribe bloqueado → Voxtral); el equipo de modelos.

> ¿Y cómo lo construí? Con inteligencia artificial, de punta a punta. Creé mi cuenta de AWS y conecté Claude Code, con Opus 5.5, al servidor MCP y a las skills que AWS ofrece para agentes. Con ellos revisamos qué servicios entraban en el plan gratuito y decidimos cada pieza de la arquitectura.
>
> Opus dirigía el desarrollo y delegaba tareas a modelos más baratos, como Muse Ember 1.1 en OpenCode. Usé skills para cazar bugs y pulir el diseño, y al final Fable 5.2 revisó el sistema completo antes de entregar. Igual que en la app: la IA propone, yo decido.

## 3:56 · Pruébalo

**En pantalla:** logo, la frase del producto, el enlace a la demo y el botón «Entrar con la cuenta demo».

> El viernes, nadie tuvo que acordarse: la frase ya estaba en el tablero. Minuta Facilito: tus reuniones se convierten en tareas que tú y tus agentes de IA pueden seguir. Pruébalo con la cuenta demo; el enlace está en la descripción.
