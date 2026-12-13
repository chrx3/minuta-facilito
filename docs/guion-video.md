# Guion del video de Minuta Facilito

**Duración objetivo: 4:25. Límite duro de la hackathon: 5:00; pasarse descalifica.** Cronometra el ensayo completo. Si te pasas, recorta primero las pausas de la demo, no el cierre.

**Cómo se graba:** screencast con tu herramienta de grabación de pantalla y tu voz. Conviene grabar **por bloques** (una toma por sección de abajo) y unirlas después. Así un error solo obliga a repetir ese bloque.

## Antes de grabar

- **Navegador:** Chrome, con la sesión iniciada en https://main.d32v0mfvwuzke0.amplifyapp.com usando una cuenta tuya o la demo. Prueba que el micrófono funciona.
- **Audífonos puestos.** Así tu micrófono no capta las voces de «Ellos» por los parlantes y no se graban dos veces.
- **Voces de «Ellos»:**
  - Abre `demo-video/voces.html` en otra pestaña de Chrome. Es un panel que reproduce, en orden, las líneas pregeneradas de Marco y Sofía cada vez que pulsas Espacio.
  - En la grabación, al activar «Grabar también a los demás», comparte **esa pestaña** con «Compartir audio» activado.
  - Pulsa «Reiniciar» antes de cada toma.
- **Claude Code (tramo MCP):** déjalo probado antes de grabar, sin improvisar en la toma.
  1. Crea un token en **Agentes** con la etiqueta exacta `Claude Code`. Ese nombre es el que firma las notas en el tablero.
  2. Conecta Claude Code una vez con el comando que muestra esa página. El token nunca debe salir en pantalla.
  3. Deja el tablero abierto en la misma cuenta dueña del token.
- **Dictado al agente:** prueba una vez el botón de micrófono del panel «Preguntar a la reunión» con tus audífonos, para que el navegador ya tenga el permiso del micrófono y no salga el diálogo en la toma.
- **Tiempo de procesamiento:** el procesamiento real tarda unas decenas de segundos. Usa un corte honesto en «Procesando…» y vuelve con la minuta lista, sin fingir que fue instantáneo.

---

## 0:00–0:25 · El problema (25 s)

**En pantalla:** el título «Minuta Facilito» y la frase *De la reunión, nadie recuerda quién quedó en qué.*

**Locución:**

> «Las reuniones terminan, y con ellas se evaporan los acuerdos. ¿Quién asumió esta tarea? ¿Para cuándo era? Tomar notas mientras participas distrae, y transcribir una grabación toma más que la reunión misma. Resultado: tareas que nadie hizo y una minuta que nadie escribió.»

## 0:25–0:50 · La solución (25 s)

**En pantalla:** la app en tres planos rápidos:
1. La grabadora con «Yo» y «Ellos».
2. Una minuta generada.
3. Las tareas propuestas y el tablero con una tarjeta firmada por un agente.

**Locución:**

> «Minuta Facilito graba tu reunión desde el navegador, separando tu voz de la de los demás. La IA transcribe, redacta la minuta y te propone las tareas, con responsable y fecha. Tú las corriges, incluso hablándole a un agente, y apruebas las que van a tu tablero. Y tus agentes de IA pueden tomarlas y trabajarlas, con el avance a la vista en tiempo real.»

## 0:50–1:30 · Arquitectura (40 s)

**En pantalla:** los dos diagramas del README («De la reunión a la minuta» y luego «Asistente y agentes»), con el cursor recorriendo el flujo. Deben leerse sin esfuerzo: amplía la página para que no quede texto pequeño.

**Locución:**

> «El navegador detecta cuándo hay voz y sube a Amazon S3 solo los tramos hablados, en bloques que respetan los turnos. Cada bloque dispara, por EventBridge, una Lambda que lo transcribe con Mistral Voxtral en Amazon Bedrock: por eso el texto aparece mientras hablas. Al terminar, Step Functions junta todo y gpt-oss-120b, también en Bedrock, redacta la minuta y propone las tareas. Todo llega en vivo por AppSync y DynamoDB. Es serverless, en us-east-2, con Cognito y Amplify. Y para los agentes hay dos puertas: el agente de cada reunión, al que puedes dictarle, y un servidor MCP con token personal para agentes como Claude Code. Los dos usan las mismas herramientas.»

Este bloque es el más denso y el que más pesa para el jurado (uso de AWS): cronométralo al ensayar y, si no entra en 40 s, recorta de la demo, no de aquí.

## 1:30–1:40 · Ir a grabar (10 s)

**En pantalla:**
1. Botón **«Grabar reunión»** de la barra superior.
2. En el selector de proyecto, **«+ Nuevo proyecto…»**, escribes «Dashboard de calidad del aire» y lo creas.
3. Activas «Grabar también a los demás» con «Pestaña o pantalla compartida».

**Locución:**

> «Desde cualquier parte, “Grabar reunión”. Creo el proyecto ahí mismo y activo grabar también a los demás.»

## 1:40–2:40 · Grabar la reunión (60 s)

**En pantalla:**
1. Pulsas Grabar y Chrome pregunta qué compartir: eliges la pestaña `voces.html` con «Compartir audio».
2. Se ven los medidores «Yo» y «Ellos» moviéndose y, en el panel «En vivo», cada turno transcrito a los pocos segundos de decirlo.
3. Lees tus líneas de Lucía y, al terminar cada una, pulsas Espacio en la pestaña de voces. Puedes dejarla visible en media pantalla o usar el atajo sin mirarla.
4. Al final, «Terminar y generar minuta» y **corte**.

**Mini guion (datos inventados):**

> **Lucía (tú):** «Revisemos el dashboard de calidad del aire. Marco, ¿qué viste en la semana piloto?»
> **Marco (voz 1):** «Los tres sensores del distrito norte ya reportan, pero el gráfico de PM2.5 se corta cuando el valor sube de 35. El eje Y no está bien escalado.»
> **Lucía:** «Sofía, ¿y desde diseño?»
> **Sofía (voz 2):** «Sí. La leyenda de alertas no se entiende: el amarillo de precaución se confunde con el naranja del fondo.»
> **Lucía:** «Decisión: mantenemos el umbral de alerta en 35 para el piloto. Marco, ¿puedes corregir el eje Y?»
> **Marco (voz 3):** «Sí, me encargo yo de corregir el eje Y del gráfico, y lo dejo listo para el miércoles.»
> **Lucía:** «Gracias, Marco. Sofía, ¿la leyenda?»
> **Sofía (voz 4):** «Yo rediseño la leyenda y la paleta de alertas, y lo entrego el viernes.»
> **Lucía:** «Perfecto. Yo envío el prototipo a la municipalidad el lunes, y ese mismo día hacemos la prueba con los tres sensores. ¿Algo más?»
> **Marco (voz 5):** «Nada más por mi parte. Gracias, Lucía, nos vemos el lunes en la prueba.»
> **Lucía:** «Gracias a los dos, cerramos.»

Lucía nombra a cada persona antes de que hable a propósito: la minuta usa esos nombres para asignar responsables.

**Ensayo verificado (2026-12-12):** este mismo guion, con tu voz reemplazada por una voz sintética, pasó por el pipeline real del sandbox. Se separaron los 11 turnos y la minuta estuvo lista en unos 30 s, con 4 tareas: Marco, corregir el eje Y (miércoles); Sofía, la leyenda (viernes); y tú, el prototipo y la prueba (lunes). Las fechas se calculan desde el día en que grabes. Las tuyas salen como «Yo»: es lo esperado, porque tu pista es el micrófono.

**Locución al cortar:** «…y listo. Ya se está transcribiendo. Volvemos con la minuta:»

## 2:40–3:20 · La minuta y la revisión por voz (40 s)

**En pantalla:**
1. La página de la reunión: arriba la grabación, a la izquierda resumen, decisiones y **tareas propuestas**, a la derecha la transcripción. Haz clic en un turno de Marco: la grabación salta ahí y suena su voz.
2. Pulsa **«Preguntar a la reunión»**, luego el micrófono, y dicta: *«Cambia la entrega de Sofía al jueves y agrega una tarea para mí: revisar los costos del piloto»*. Revisa el texto y envíalo.
3. Se ven los pasos del agente y, en la columna izquierda, las propuestas cambian solas con un resaltado violeta.
4. Cierra el panel, deja marcadas todas y pulsa el botón **«Añadir … al tablero»** (muestra cuántas van).

**Locución:**

> «Aquí está la minuta: resumen, decisiones y la transcripción, que puedo escuchar donde quiera. Las tareas no se fueron solas al tablero: me las propone. Y si algo no calza, se lo digo al agente de la reunión… y lo corrige. Ahora sí, las apruebo.»

## 3:20–4:00 · Claude Code toma una tarea por MCP (40 s)

**En pantalla:** pantalla dividida, sin cortes:
- **A la izquierda:** Claude Code ya conectado.
- **A la derecha:** el tablero, con la tarea de Marco en Pendiente.

Escribes: «trabaja en la tarea de Marco del eje Y y ve dejando notas». Deja correr al agente sin rellenar con explicación:
1. Llama a `listar_tareas` y luego a `actualizar_tarea`.
2. La tarjeta se mueve sola a «En progreso», con pulso violeta y nota `Claude Code: …`.
3. Al cerrar, salta a «Hecho».

**Locución:**

> «Y esto es lo que ninguna app de notas hace. A la izquierda, Claude Code conectado por MCP con mi token personal; a la derecha, mi tablero. Le pido que trabaje la tarea de Marco… la toma, y miren: la tarjeta se movió sola, firmada por el agente. Deja su nota de cierre y la marca como hecha. Yo no toqué nada.»

## 4:00–4:25 · Cierre (25 s)

**En pantalla:** el tablero final y, encima, la URL pública y el repositorio. Termina con el título.

**Locución:**

> «Minuta Facilito: grabas en el navegador, Amazon Bedrock transcribe y te propone las tareas, las corriges hablando y quedan en un tablero que tus agentes de IA también pueden trabajar. Sin instalar nada, con el audio borrándose a los siete días y límites de uso para cuidar los costos. Tus reuniones, por fin, terminan en algo. Pruébalo en la URL en pantalla.»

---

### Resumen de tiempos

| Bloque | Tiempo | Duración |
|---|---|---|
| Problema | 0:00–0:25 | 0:25 |
| Solución | 0:25–0:50 | 0:25 |
| Arquitectura | 0:50–1:30 | 0:40 |
| Ir a grabar | 1:30–1:40 | 0:10 |
| Grabar la reunión | 1:40–2:40 | 1:00 |
| Minuta y revisión por voz | 2:40–3:20 | 0:40 |
| Claude Code (MCP) | 3:20–4:00 | 0:40 |
| Cierre | 4:00–4:25 | 0:25 |
| **Total** | | **4:25** |

### Voces pregeneradas

Las líneas de Marco y Sofía están en `demo-video/` (voces de macOS `say`: Eddy es_MX y Paulina). Para regenerarlas:

```bash
say -v "Eddy (Español (México))" -r 175 -o 1-marco.aiff "…texto…"
afconvert -f m4af -d aac 1-marco.aiff 1-marco.m4a
```
