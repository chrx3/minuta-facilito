# Casos de uso de Minuta Facilito

Cinco escenarios concretos. Todos los nombres, empresas y datos son ficticios y sirven solo para ilustrar el flujo. Las marcas «(MCP)» indican pasos a través de un agente conectado al servidor MCP, que **ya está implementado** (Lambda `mcp-server` detrás de una API Gateway HTTP API, con token personal creado en la página «Agentes»); las marcas «(Asistente)» indican pasos en la vista «Asistente» de la propia web, también implementada: pregunta en español y el agente responde con tus datos reales (y puede crear, mover y comentar tareas), mostrando cada paso en vivo mientras trabaja. MCP y Asistente comparten las mismas 10 herramientas y el aislamiento por dueño: cada agente ve solo los datos de quien lo conectó y deja notas firmadas (su nombre de token en el MCP; «Asistente» en la web).

Nota técnica breve: en todos los escenarios la minuta y las tareas las redacta gpt-oss-120b (`openai.gpt-oss-120b-1:0`) en Amazon Bedrock sobre la transcripción de Mistral Voxtral Small, a un costo total de ≈ USD 0,01 por hora de reunión. Las tareas se crean como propuestas a nombre del dueño de la reunión (`owner` explícito en el pipeline): aparecen en la página de la reunión y pasan a su tablero personal cuando las aprueba; ahí se arrastran entre columnas. El audio se corta por turnos de voz (bloques de hasta 30 s por pista, ordenados por su tiempo de inicio), no en trozos fijos; la pista «Ellos» se captura compartiendo pestaña o pantalla con audio en Chrome/Edge, o eligiendo una entrada de audio (un dispositivo virtual como BlackHole o VB-Cable) en cualquier navegador.

## 1. Equipo de desarrollo: daily y planning con un agente que toma tareas

**Contexto.** Un equipo de 4 personas desarrolla una aplicación interna. Cada mañana hacen una daily de 15 minutos y los lunes una sesión de planning. El problema clásico: de la daily salen cinco compromisos («yo arreglo el login», «hay que subir el seed de datos») que dos días después nadie recuerda. Quieren que el trabajo acordado se convierta en tareas visibles y que su agente de código (Claude Code) pueda ir cerrándolas.

**Flujo paso a paso.**

1. La tech lead crea el proyecto «App interna» en Minuta Facilito.
2. A las 9:00 abre la reunión en una pestaña de Chrome, marca «Grabar también a los demás» y comparte la ventana de Meet con audio (o, desde cualquier navegador, elige el dispositivo virtual por donde sale el audio de la reunión). Antes de empezar avisa al equipo que va a grabar, y la daily ocurre.
3. A los 15 minutos pulsa «Terminar y generar minuta». El texto ya fue apareciendo en vivo, turno a turno, mientras hablaban; en un par de minutos el pipeline reutiliza esas transcripciones y redacta la minuta.
4. La página de la reunión le propone las tareas de la daily: «Corregir redirección tras login caducado — Marco, vence mañana», «Subir seed de datos de prueba al entorno dev — Yo, vence el jueves», cada una con su fecha extraída de la conversación. Corrige lo que haga falta, descarta lo que no era un compromiso y pulsa «Añadir al tablero»: ahora están en su tablero personal por proyecto.
5. La tech lead conecta Claude Code una sola vez con un token de su cuenta creado en **Agentes** (etiqueta «Claude Code», así firma sus notas) y le pide (MCP): «Toma la tarea de Marco en Minuta Facilito y trabájala». El agente empieza por `listar_tareas`, abre la tarea de Marco con `ver_tarea` y la marca En progreso con una nota usando `actualizar_tarea` —el agente trabaja sobre los datos de la dueña del token, que es quien grabó la daily y creó el proyecto—.
6. En el tablero, la tarjeta se mueve sola a «En progreso»: pulsa en violeta, muestra el aviso «Claude Code la movió» y la nota del agente («trabajando en la redirección…») firmada con ese nombre.
7. Al terminar, el agente marca la tarea como Hecho con `actualizar_tarea` y, si quiere dejar el detalle sin mover el estado, agrega notas con `comentar_tarea`. La tech lead lo ve en el tablero sin que nadie haya tocado nada.
8. El lunes, en el planning, el equipo revisa la minuta de la semana anterior buscando «¿qué decidimos sobre caché?» (MCP: `buscar_en_reuniones`) antes de decidir de nuevo.

**Beneficio.** Desaparece la «minuta que nadie lee» y el «yo pensé que lo hacía otro»: cada acuerdo sale de la reunión como tarjeta con responsable y fecha, y un agente de código puede ejecutarlas mientras el equipo sigue en lo suyo, con el avance visible en tiempo real.

## 2. Consultora ambiental: monitoreo de sensores y reuniones con clientes

**Contexto.** Una consultora ambiental ficticia («Andes Ambiental») instala estaciones de monitoreo de calidad del aire y mantiene reuniones con municipalidades y empresas para revisar datos, acordar umbrales de alerta y planificar mantenciones. Los clientes piden «que quede por escrito quién hace qué». Las reuniones son presenciales en la oficina del cliente o híbridas por Teams.

**Flujo paso a paso.**

1. El consultor crea un proyecto por cliente: «Monitoreo PM2.5 — Municipalidad de X» (nombre ficticio).
2. En la reunión presencial activa solo su micrófono (pista «Yo»); en la parte híbrida por Teams suma la pista «Ellos» compartiendo la ventana con audio en Chrome/Edge o eligiendo el dispositivo virtual de entrada que lleva el audio de Teams.
3. Al terminar, la minuta queda con el resumen («Se revisó el comportamiento del sensor del norte durante la semana de altas temperaturas»), las decisiones («Se baja el umbral de alerta a 35 µg/m³», dato de ejemplo) y las tareas propuestas: «Enviar informe de mantención de la estación 3 — Sofía, vence el viernes 18», que el consultor revisa y pasa a su tablero.
4. El consultor repasa la minuta con el cliente en la siguiente visita, desde su cuenta (todavía no hay un enlace para compartirla; el texto queda en su cuenta y el audio se borra solo a los 7 días).
5. Semanas después, ante una duda del cliente («¿quedamos en cambiar la batería de la estación 2 o en esperar?»), el consultor lo pregunta en la vista **Asistente** de la propia web (Asistente): ve los pasos en vivo («Buscando «batería estación 2» en tus reuniones», «Leyendo una reunión») y la respuesta sale de `buscar_en_reuniones` y `ver_reunion` (resumen, decisiones y tareas; la transcripción solo si se pide), en vez de revisar correos. Lo mismo puede pedirse a su agente desde su cliente (MCP).
6. Un agente (MCP) —o el propio consultor, pidiéndolo al Asistente— revisa cada mañana el tablero con `listar_tareas` (pendientes del proyecto del cliente) y, ante una mantención de sensor por vencer, deja el aviso en la propia tarea con `comentar_tarea`; la tarjeta pulsa en violeta y la nota queda firmada en el tablero, para que ninguna quede vencida en silencio.

**Beneficio.** Cada reunión con cliente termina con un acta escrita, decisiones fechadas y tareas asignadas, sin que el consultor tenga que redactar nada a mano después. La trazabilidad «qué acordamos» se responde en segundos y con la conversación original como respaldo.

## 3. Estudiantes: trabajos grupales sin perderse entre mensajes

**Contexto.** Tres estudiantes de ingeniería cursan un proyecto semestral. Se reúnen por Meet dos veces por semana, pero la mitad de los acuerdos muere en el chat: «¿alguien quedó en hacer el marco teórico?». Ninguno tiene tiempo de redactar actas: grabar y que lo haga la app es lo único sostenible.

**Flujo paso a paso.**

1. Una estudiante crea el proyecto «Proyecto semestral» y comparte pantalla en Meet.
2. Graba la reunión con las dos pistas (su micrófono + audio de Meet). Al finalizar, la minuta separa quién dijo qué por contexto y propone las tareas: «Modelar la base de datos — Tomás, vence el martes», «Cotizar sensores para el prototipo — Yo».
3. Ella las aprueba y quedan en su tablero. Como el tablero es personal (todavía no hay equipos), antes de la siguiente reunión lo comparte en pantalla y entre los tres deciden qué tarjetas arrastrar a En progreso o Hecho (o usa el menú de mover).
4. La semana siguiente, antes de grabar de nuevo, consultan la minuta anterior en la app para repasar decisiones en 30 segundos.
5. (MCP) El agente de una de ellas —conectado con su token, así que trabaja solo sobre **sus** tareas, porque el tablero es personal y sin equipos— toma «Escribir script de limpieza de datos del sensor» con `listar_tareas`/`ver_tarea`, la deja Hecho con `actualizar_tarea` y enlaza el archivo en una nota con `comentar_tarea`; la nota queda visible en su tablero para repasarla juntos en la siguiente sesión.

**Beneficio.** El trabajo grupal deja de depender de la memoria del chat: hay un solo lugar con los acuerdos, los responsables y las fechas, y la minuta se escribe sola mientras conversan.

## 4. Freelancer con varios clientes: nada se mezcla, nada se olvida

**Contexto.** Una diseñadora freelancer trabaja en paralelo para tres clientes. Cada cliente tiene sus reuniones, sus promesas y sus fechas. Su problema no es grabar: es que un compromiso verbal con un cliente («te entrego la propuesta el jueves») se pierde entre reuniones de otros clientes.

**Flujo paso a paso.**

1. Crea tres proyectos, uno por cliente, y graba cada reunión dentro del proyecto correcto (presencial con micrófono o videollamada con las dos pistas).
2. Cada minuta propone sus tareas en el proyecto respectivo; una vez aprobadas, el tablero personal las muestra todas juntas, filtrables por proyecto (aquí, por cliente), con responsable y fecha.
3. El lunes revisa vencimientos: «Propuesta rebranding — Cliente A, vence jueves», «Ajustar mockups — Cliente B, vence mañana». Mueve lo que está en curso.
4. Cuando un cliente pregunta «¿en qué quedamos con el presupuesto?», abre la minuta de esa reunión (resumen, decisiones y transcripción) en vez de releer correos.
5. (MCP) Su agente de IA, conectado con su token personal, revisa el tablero con `listar_tareas` (pendientes, ordenadas por vencimiento) y le deja en la tarea correspondiente una nota con `comentar_tarea` sobre qué preparar hoy; después de que ella lo confirma, marca «Enviar presentación» como Hecho con `actualizar_tarea` y una nota breve. Cuando cambia una tarjeta desde fuera, esta pulsa en violeta y la nota aparece firmada con el nombre del agente. El mismo pedido puede hacerse sin salir de la web, en la vista **Asistente** (Asistente): «Marca como hecha la presentación del Cliente B y deja una nota».

**Beneficio.** Separación por cliente y una sola vista de vencimientos: menos promesas olvidadas, menos tiempo redactando actas entre reunión y reunión, y lo acordado con cada cliente se encuentra en segundos.

## 5. Reuniones presenciales: solo el micrófono, sin video

**Contexto.** Una oficina pequeña no usa videollamadas: se reúne alrededor de una mesa, a veces con una persona por teléfono en altavoz. No hay audio de sistema que capturar y no siempre hay Chrome a mano: basta una grabación de voz limpia en una sola pista.

**Flujo paso a paso.**

1. Se crea el proyecto «Operación semanal» y se abre la app en el navegador de la computadora de la sala (o en un teléfono sobre la mesa: en móvil la grabadora usa solo el micrófono).
2. Se graba activando solo el micrófono (pista «Yo»): todos hablan hacia él. Opcionalmente se sube después una grabación de audio o video ya existente (la app la decodifica, la segmenta por turnos de voz como pista «Ellos» y la trata igual).
3. La minuta ordena la conversación, infiere a los hablantes por contexto cuando se nombran entre sí («—Según lo que dijo Pablo, la bodega…») y extrae tareas con responsable solo si quedaron claras en la conversación; si un responsable no se puede deducir, la tarea queda sin asignar en vez de inventar uno.
4. Las tareas aprobadas alimentan el tablero; cada semana la reunión abre revisando el tablero y la minuta anterior.
5. Como el audio crudo expira a los 7 días, solo permanece el texto de la minuta, controlado por el dueño de la cuenta.

**Beneficio.** El caso más simple posible —una sola pista— produce el mismo resultado: decisiones escritas y tareas con responsable y fecha, sin software de grabación de pantalla ni transcripción manual. Es el camino de entrada para equipos que nunca han tomado actas formales.
