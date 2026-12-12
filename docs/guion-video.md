# Guion del video de Minuta Facilito

**Duración objetivo: 4:30 (máximo). Límite duro de la hackathon: 5:00 — pasarse descalifica.** Cronometra el ensayo completo; si te pasas, recorta primero las pausas de la demo, no el cierre.

**Antes de grabar (checklist rápido):**

- URL pública: https://main.d32v0mfvwuzke0.amplifyapp.com — sesión iniciada y micrófono funcionando.
- Navegador Chrome o Edge (solo ahí funciona grabar «Ellos»); a mano el diálogo de compartir pantalla con «Compartir audio» activado.
- El tramo MCP de la demo (3:15–3:55) requiere el servidor MCP desplegado y el agente (Claude Code) conectado con tu token personal. Si al momento de grabar el MCP aún no está listo, graba el video sin ese tramo y avísalo al jurado como «en construcción»; no guiones una demo que en pantalla no ocurre.
- La reunión ficticia siguiente dura ~75–90 segundos leída en voz natural. Al detener la grabación, el procesamiento real puede tardar lo suyo: usa un corte honesto al estado «Procesando…» y vuelve con la minuta ya lista (sin fingir que fue instantáneo). Como referencia medida en una prueba distinta (reunión ficticia de 39 s con 3 voces), del disparo del pipeline a la minuta lista pasaron ≈ 17 s, con las 3 tareas y sus responsables ya extraídos.

---

## 0:00–0:30 · El problema

**En pantalla:** cámara tuya o pantalla con el título «Minuta Facilito» y la frase: *De la reunión, nadie recuerda quién quedó en qué.* Alterna dos tomas: una reunión cualquiera y una lista de tareas vacía/notas sueltas.

**Locución (30 s):**

> «Las reuniones terminan, y con ellas se evaporan los acuerdos. ¿Quién asumió esta tarea? ¿Para cuándo era? Tomar notas mientras participas distrae; transcribir una grabación a mano toma más que la reunión misma. Resultado: decisiones que se repiten, tareas que nadie hizo y una minuta que nadie escribió.»

## 0:30–1:00 · La solución

**En pantalla:** la app abierta — grabadora con las dos pistas «Yo»/«Ellos» y el tablero de fondo. Muestra en 3 planos rápidos: ① grabando, ② la minuta generada, ③ una tarjeta moviéndose en el tablero.

**Locución (30 s):**

> «Minuta Facilito graba tu reunión desde el navegador, en dos pistas: tu micrófono y el audio de los demás. La inteligencia artificial transcribe todo, redacta la minuta —resumen, decisiones y tareas con responsable y fecha— y esas tareas aparecen solas en tu tablero. Y todavía más: un agente de IA puede tomar esas tareas y trabajarlas, con el avance visible en tiempo real.»

## 1:00–1:45 · Arquitectura (45 s)

**En pantalla:** el diagrama de `README.md` completo en pantalla, con un cursor que recorre el flujo. Nada de texto pequeño: el diagrama debe leerse en 45 segundos. Si el video es solo screencast, dibuja el recorrido con un puntero encima del diagrama.

**Locución (45 s):**

> «El navegador sube el audio en tramos de treinta segundos a Amazon S3, omitiendo los silencios. Una mutación dispara AWS Step Functions, que transcribe los tramos en paralelo con Mistral Voxtral Small en Amazon Bedrock. Después, gpt-oss-120b —el modelo abierto de OpenAI en Amazon Bedrock— redacta la minuta y crea las tareas en DynamoDB vía AppSync, y el tablero se actualiza solo. Todo corre en la Región us-east-2, con Cognito, Amplify Hosting y Lambda… y cuesta alrededor de un centavo de dólar por hora de reunión. La siguiente pieza, en construcción, es un servidor MCP en Lambda y API Gateway para que los agentes consulten y actualicen el mismo tablero.»

## 1:45–4:00 · Demo en vivo (2:15)

Datos ficticios: proyecto «Dashboard de calidad del aire», tres personas (tú como Lucía, la PM, hablandole al micrófono; Marco y Sofía con voces grabadas o interpretadas por ti). No menciones clientes ni datos reales.

### 1:45–2:05 · Crear el proyecto (20 s)

**En pantalla:** la app → Proyectos → escribes «Dashboard de calidad del aire» → Crear proyecto. Hazlo en vivo, sin cortes.

**Locución (20 s):**

> «Creo el proyecto. Aquí va a caer todo: las reuniones, la minuta y las tareas. Ahora grabo la revisión semanal del dashboard de calidad del aire.»

### 2:05–3:00 · Grabar la reunión guionizada (55 s)

**En pantalla:** marcás «Grabar también a los demás», compartís la ventana/pantalla con audio (o simulas la pista «Ellos» con los niveles moviéndose), se ven los medidores «Yo» y «Ellos» y el contador de tramos subidos. Leé el mini guion siguiente en voz alta (puedes interpretar a las tres personas). Al terminar, pulsas «Terminar y generar minuta», se ve «Subiendo audio… / Iniciando la transcripción…» y haces **corte** a la minuta ya lista.

**Locución (55 s, incluye leer la reunión):**

> «Estamos grabando, con aviso a todos. Les leo la reunión:»
>
> *(sigue el mini guion de abajo, actuado)*

### Mini guion de la reunión ficticia (3 personas, ~75–90 s leído)

Personas: **Lucía** (tú, «Yo», PM), **Marco** (desarrollador, «Ellos») y **Sofía** (diseño/datos, «Ellos»). Todos los datos son inventados.

> **Lucía:** «Revisemos el dashboard de calidad del aire. Marco, ¿qué viste en la semana piloto?»
>
> **Marco:** «Los tres sensores del distrito norte ya reportan, pero el gráfico de PM2.5 se corta cuando el valor sube de 35. El eje Y no está bien escalado.»
>
> **Sofía:** «Y la leyenda de alertas no se entiende: el amarillo de “precaución” se confunde con el naranja del fondo.»
>
> **Lucía:** «Decisión entonces: mantenemos el umbral de alerta en 35 como valor de ejemplo para el piloto, por ahora. Marco, ¿puedes corregir el eje Y?»
>
> **Marco:** «Sí, lo dejo para el miércoles.»
>
> **Sofía:** «Yo rediseño la leyenda y la paleta de alertas, y lo entrego el viernes.»
>
> **Lucía:** «Perfecto. Yo envío el prototipo actualizado a la municipalidad piloto y acordamos la prueba con los tres sensores para el lunes. ¿Algo más? …Gracias, cerramos.»

*(Al detener la grabación: «…y listo. La app ya está transcribiendo. Volvemos con la minuta lista:» y corte.)*

### 3:00–3:15 · Ver la minuta y las tareas (15 s)

**En pantalla:** la `MeetingView`: resumen, decisiones, la lista de tareas extraídas y, desplegada, un fragmento de la transcripción con hablantes. Resalta con el cursor las tres tareas (Marco/miércoles, Sofía/viernes, Yo/lunes).

**Locución (15 s):**

> «Aquí está la minuta: resumen, decisiones y la transcripción limpia con quién dijo qué. Y fíjense: ya hay tres tareas, con responsable y fecha, extraídas de la conversación.»

### 3:15–3:55 · El agente toma una tarea vía MCP (40 s)

**En pantalla:** terminal con el agente (Claude Code). Escribes la orden; se ve cómo lista las tareas, toma la de Marco («Corregir eje Y del gráfico PM2.5»), la marca En progreso y trabaja brevemente (o muestras su resumen de trabajo). En paralelo, o en pantalla dividida, el tablero: la tarjeta se mueve sola a «En progreso» mostrando `🤖 Claude Code …`; al terminar el agente marca Hecho con un comentario y la tarjeta salta a «Hecho» sola.

**Locución (40 s):**

> «Esto es lo que ninguna app de notas hace: abro mi agente, Claude Code, conectado por MCP, y le digo: “toma mi tarea de Minuta Facilito y trabájala”. Él la lista, se la asigna y la marca en progreso… y miren el tablero: la tarjeta se movió sola, con el robot del agente. Trabaja, deja su comentario y la marca como hecha. La reunión se convirtió en trabajo ejecutado, y el avance se vio en vivo.»

### 3:55–4:00 · Puente al cierre (5 s)

**En pantalla:** tablero completo con la tarea ya en «Hecho».

**Locución (5 s):**

> «Reunión, minuta, tarea, agente, avance. Ese es el ciclo.»

## 4:00–4:30 · Cierre (30 s)

**En pantalla:** la app con el tablero final y, encima, la URL pública y el repositorio. Cierra con el logo/título.

**Locución (30 s):**

> «Minuta Facilito: grabas en el navegador, Amazon Bedrock transcribe y redacta, y tus tareas quedan en un tablero que se actualiza solo y que tus agentes de IA también pueden trabajar. Sin instalaciones, con el audio borrándose a los siete días y un costo de alrededor de un centavo de dólar por hora de reunión. Tus reuniones, por fin, terminan en algo. Pruébalo en la URL en pantalla.»

---

### Resumen de tiempos

| Bloque | Tiempo | Duración |
|---|---|---|
| Problema | 0:00–0:30 | 0:30 |
| Solución | 0:30–1:00 | 0:30 |
| Arquitectura | 1:00–1:45 | 0:45 |
| Demo: crear proyecto | 1:45–2:05 | 0:20 |
| Demo: grabar reunión guionizada | 2:05–3:00 | 0:55 |
| Demo: minuta y tareas | 3:00–3:15 | 0:15 |
| Demo: MCP (agente toma la tarea) | 3:15–3:55 | 0:40 |
| Demo: puente | 3:55–4:00 | 0:05 |
| Cierre | 4:00–4:30 | 0:30 |
| **Total** | | **4:30** |
