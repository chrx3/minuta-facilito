# Casos de uso de Minuta Facilito

Cinco escenarios concretos. Todos los nombres, empresas y datos son ficticios y sirven solo para ilustrar el flujo. Las marcas «(MCP)» indican pasos del servidor MCP, que está en construcción: el resto del flujo ya funciona hoy.

Nota técnica breve: en todos los escenarios la minuta y las tareas las redacta gpt-oss-120b (`openai.gpt-oss-120b-1:0`) en Amazon Bedrock sobre la transcripción de Mistral Voxtral Small, a un costo total de ≈ USD 0,01 por hora de reunión. Las tareas se crean a nombre del dueño de la reunión (`owner` explícito en el pipeline), así que aparecen directamente en su tablero personal.

## 1. Equipo de desarrollo: daily y planning con un agente que toma tareas

**Contexto.** Un equipo de 4 personas desarrolla una aplicación interna. Cada mañana hacen una daily de 15 minutos y los lunes una sesión de planning. El problema clásico: de la daily salen cinco compromisos («yo arreglo el login», «hay que subir el seed de datos») que dos días después nadie recuerda. Quieren que el trabajo acordado se convierta en tareas visibles y que su agente de código (Claude Code) pueda ir cerrándolas.

**Flujo paso a paso.**

1. La tech lead crea el proyecto «App interna» en Minuta Facilito.
2. A las 9:00 abre la reunión en una pestaña de Chrome, marca «Grabar también a los demás» y comparte la ventana de Meet con audio. La daily ocurre; les avisa al equipo que está grabando.
3. A los 15 minutos pulsa «Terminar y generar minuta». En menos de un minuto el pipeline transcribe (30 s por tramo, en paralelo) y redacta la minuta.
4. En su tablero personal por proyecto ya están las tareas de la daily: «Corregir redirección tras login caducado — Marco, vence mañana», «Subir seed de datos de prueba al entorno dev — Yo, vence el jueves», cada una con su fecha extraída de la conversación.
5. Marco abre Claude Code en su repo y le pide (MCP): «Toma mis tareas pendientes de Minuta Facilito y trabaja en la primera». El agente lista las tareas, elige la suya y la marca En progreso (`actualizar_tarea`).
6. En el tablero, la tarjeta se mueve sola a «En progreso» y muestra `🤖 Claude Code: trabajando en la redirección…`.
7. Al terminar, el agente marca la tarea como Hecho y deja un comentario con el resumen del cambio. La tech lead lo ve en el tablero sin que nadie haya tocado nada.
8. El lunes, en el planning, el equipo revisa la minuta de la semana anterior buscando «¿qué decidimos sobre caché?» (MCP: `buscar_en_reuniones`) antes de decidir de nuevo.

**Beneficio.** Desaparece la «minuta que nadie lee» y el «yo pensé que lo hacía otro»: cada acuerdo sale de la reunión como tarjeta con responsable y fecha, y un agente de código puede ejecutarlas mientras el equipo sigue en lo suyo, con el avance visible en tiempo real.

## 2. Consultora ambiental: monitoreo de sensores y reuniones con clientes

**Contexto.** Una consultora ambiental ficticia («Andes Ambiental») instala estaciones de monitoreo de calidad del aire y mantiene reuniones con municipalidades y empresas para revisar datos, acordar umbrales de alerta y planificar mantenciones. Los clientes piden «que quede por escrito quién hace qué». Las reuniones son presenciales en la oficina del cliente o híbridas por Teams.

**Flujo paso a paso.**

1. El consultor crea un proyecto por cliente: «Monitoreo PM2.5 — Municipalidad de X» (nombre ficticio).
2. En la reunión presencial activa solo su micrófono (pista «Yo») y deja el celular con la app grabando sobre la mesa; en la parte híbrida por Teams suma la pista «Ellos» desde Chrome con el audio de la ventana.
3. Al terminar, la minuta queda con el resumen («Se revisó el comportamiento del sensor del norte durante la semana de altas temperaturas»), las decisiones («Se baja el umbral de alerta a 35 µg/m³», dato de ejemplo) y las tareas: «Enviar informe de mantención de la estación 3 — Sofía, vence el viernes 18».
4. El consultor comparte la minuta con el cliente en la siguiente visita (el texto queda en su cuenta; el audio se borra solo a los 7 días).
5. Semanas después, ante una duda del cliente («¿quedamos en cambiar la batería de la estación 2 o en esperar?»), el consultor busca en sus reuniones (MCP: `buscar_en_reuniones`) y abre el resumen exacto (MCP: `ver_resumen_reunion`) en vez de revisar correos.
6. Un agente (MCP) revisa cada mañana las tareas con vencimiento próximo y avisa en el tablero marcando las notas correspondientes, para que ninguna mantención de sensor quede vencida en silencio.

**Beneficio.** Cada reunión con cliente termina con un acta escrita, decisiones fechadas y tareas asignadas, sin que el consultor tenga que redactar nada a mano después. La trazabilidad «qué acordamos» se responde en segundos y con la conversación original como respaldo.

## 3. Estudiantes: trabajos grupales sin perderse entre mensajes

**Contexto.** Tres estudiantes de ingeniería cursan un proyecto semestral. Se reúnen por Meet dos veces por semana, pero la mitad de los acuerdos muere en el chat: «¿alguien quedó en hacer el marco teórico?». Ninguno tiene tiempo de redactar actas: grabar y que lo haga la app es lo único sostenible.

**Flujo paso a paso.**

1. Una estudiante crea el proyecto «Proyecto semestral» y comparte pantalla en Meet.
2. Graba la reunión con las dos pistas (su micrófono + audio de Meet). Al finalizar, la minuta separa quién dijo qué por contexto y extrae las tareas: «Modelar la base de datos — Tomás, vence el martes», «Cotizar sensores para el prototipo — Yo».
3. Las tareas quedan en el tablero del proyecto. Cada uno abre el suyo antes de la siguiente reunión y mueve las tarjetas a En progreso/Hecho con los botones del tablero.
4. La semana siguiente, antes de grabar de nuevo, consultan la minuta anterior en la app para repasar decisiones en 30 segundos.
5. (MCP) El agente de uno de ellos toma la tarea «Escribir script de limpieza de datos del sensor» y la deja Hecho con un comentario enlazando el archivo, visible para todo el grupo en la siguiente sesión.

**Beneficio.** El trabajo grupal deja de depender de la memoria del chat: hay un solo lugar con los acuerdos, los responsables y las fechas, y la minuta se escribe sola mientras conversan.

## 4. Freelancer con varios clientes: nada se mezcla, nada se olvida

**Contexto.** Una diseñadora freelancer trabaja en paralelo para tres clientes. Cada cliente tiene sus reuniones, sus promesas y sus fechas. Su problema no es grabar: es que un compromiso verbal con un cliente («te entrego la propuesta el jueves») se pierde entre reuniones de otros clientes.

**Flujo paso a paso.**

1. Crea tres proyectos, uno por cliente, y graba cada reunión dentro del proyecto correcto (presencial con micrófono o videollamada con las dos pistas).
2. Cada minuta genera sus tareas en el proyecto respectivo; el tablero personal las muestra todas juntas, filtrables por cliente, con responsable y fecha.
3. El lunes revisa vencimientos: «Propuesta rebranding — Cliente A, vence jueves», «Ajustar mockups — Cliente B, vence mañana». Mueve lo que está en curso.
4. Cuando un cliente pregunta «¿en qué quedamos con el presupuesto?», abre la minuta de esa reunión (resumen, decisiones y transcripción) en vez de releer correos.
5. (MCP) Su agente de IA, conectado con su token, revisa sus tareas pendientes y le comenta en el tablero qué preparar hoy según vencimientos, o marca como Hecho la tarea «Enviar presentación» después de que ella lo confirma.

**Beneficio.** Separación por cliente y una sola vista de vencimientos: menos promesas olvidadas, menos tiempo redactando actas entre reunión y reunión, y denominadores comunes («lo que acordé con cada cliente») localizables en segundos.

## 5. Reuniones presenciales: solo el micrófono, sin video

**Contexto.** Una oficina pequeña no usa videollamadas: se reúne alrededor de una mesa, a veces con una persona por teléfono en altavoz. No hay audio de sistema que capturar y no siempre hay Chrome a mano: basta una grabación de voz limpia en una sola pista.

**Flujo paso a paso.**

1. Se crea el proyecto «Operación semanal» y se abre la app en el navegador de la computadora de la sala.
2. Se graba activando solo el micrófono (pista «Yo»): todos hablan hacia él. Opcionalmente se sube después una grabación de audio ya existente (la app la convierte a «Ellos» y la trocea igual).
3. La minuta ordena la conversación, infiere a los hablantes por contexto cuando se nombran entre sí («—Según lo que dijo Pablo, la bodega…») y extrae tareas con responsable solo si quedaron claras en la conversación; si un responsable no se puede deducir, la tarea queda sin asignar en vez de inventar uno.
4. Las tareas alimentan el tablero; cada semana la reunión abre revisando el tablero y la minuta anterior.
5. Como el audio crudo expira a los 7 días, solo permanece el texto de la minuta, controlado por el dueño de la cuenta.

**Beneficio.** El caso más simple posible —una sola pista— produce el mismo resultado: decisiones escritas y tareas con responsable y fecha, sin software de grabación de pantalla ni transcripción manual. Es el camino de entrada para equipos que nunca han tomado actas formales.
