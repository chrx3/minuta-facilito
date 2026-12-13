/**
 * Sample data of the public demo account: two projects with finished minutas, tasks on the board and
 * proposals waiting for review. Dates are relative to the day of the reset so the board never looks stale.
 */
type Turn = { time: string; speaker: string; text: string };

export type SeedTask = {
  title: string;
  details: string;
  assignee?: string;
  dueInDays?: number;
  status: 'PROPOSED' | 'TODO' | 'IN_PROGRESS' | 'DONE';
};

export type SeedMeeting = {
  title: string;
  daysAgo: number;
  durationSec: number;
  summary: string;
  decisions: string[];
  speakers: { label: string; probableName: string | null }[];
  turns: Turn[];
  tasks: SeedTask[];
};

export type SeedProject = { name: string; description: string; meetings: SeedMeeting[]; tasks: SeedTask[] };

export const DEMO_SEED: SeedProject[] = [
  {
    name: 'Piloto app de reservas',
    description: 'Prueba de la app de reservas con la municipalidad antes del lanzamiento.',
    tasks: [
      { title: 'Revisar los costos del piloto', details: 'Comparar el presupuesto con el gasto real de la primera semana.', dueInDays: 5, status: 'TODO' },
    ],
    meetings: [
      {
        title: 'Planificación del piloto',
        daysAgo: 1,
        durationSec: 312,
        summary:
          'El equipo acordó lanzar el piloto de la app de reservas con la municipalidad. Lucía enviará el prototipo y coordinará la prueba con los funcionarios; Marco se encarga de los correos de confirmación y Sofía de la página de precios. Quedó pendiente definir cómo medir la adopción.',
        decisions: [
          'El piloto parte con 20 funcionarios de la municipalidad.',
          'Las reservas se confirman por correo; los SMS quedan para una segunda etapa.',
          'La página de precios se publica antes del anuncio a clientes.',
        ],
        speakers: [
          { label: 'Yo', probableName: 'Lucía' },
          { label: 'Persona 1', probableName: 'Marco' },
          { label: 'Persona 2', probableName: 'Sofía' },
        ],
        turns: [
          { time: '00:04', speaker: 'Yo', text: 'Partamos con el piloto. La municipalidad confirmó que nos presta veinte funcionarios para probar la app.' },
          { time: '00:19', speaker: 'Persona 1', text: 'Buenísimo. ¿Las confirmaciones de reserva van por correo o por SMS?' },
          { time: '00:31', speaker: 'Yo', text: 'Por correo por ahora. Los SMS los dejamos para la segunda etapa, cuestan más.' },
          { time: '00:45', speaker: 'Persona 1', text: 'Entonces yo dejo listos los correos de confirmación para el miércoles.' },
          { time: '01:02', speaker: 'Persona 2', text: 'Yo actualizo la página de precios; necesitamos que esté publicada antes del anuncio.' },
          { time: '01:20', speaker: 'Yo', text: 'Perfecto. Yo envío el prototipo a la municipalidad el lunes, y ese mismo día hacemos la prueba con ellos.' },
          { time: '01:41', speaker: 'Persona 2', text: '¿Y cómo vamos a medir si la gente realmente lo usa?' },
          { time: '01:55', speaker: 'Yo', text: 'Buena pregunta. Propongo contar reservas por día y preguntarles al final con una encuesta corta.' },
          { time: '02:14', speaker: 'Persona 1', text: 'Me parece. Alguien debería preparar esa encuesta.' },
        ],
        tasks: [
          { title: 'Dejar listos los correos de confirmación', details: 'Plantillas de confirmación y recordatorio de reserva.', assignee: 'Marco', dueInDays: 2, status: 'IN_PROGRESS' },
          { title: 'Actualizar la página de precios', details: 'Publicarla antes del anuncio a clientes.', assignee: 'Sofía', dueInDays: 3, status: 'TODO' },
          { title: 'Enviar el prototipo a la municipalidad', details: 'Incluir instrucciones de uso para los funcionarios.', assignee: 'Lucía', dueInDays: 0, status: 'DONE' },
          { title: 'Preparar una encuesta corta de adopción', details: 'Tres o cuatro preguntas para el final del piloto.', dueInDays: 7, status: 'PROPOSED' },
          { title: 'Definir cómo contar reservas por día', details: 'Acordar la métrica de adopción del piloto.', assignee: 'Lucía', dueInDays: 4, status: 'PROPOSED' },
        ],
      },
    ],
  },
  {
    name: 'Feria de emprendimiento',
    description: 'Stand de la empresa en la feria regional de emprendimiento.',
    tasks: [],
    meetings: [
      {
        title: 'Coordinación del stand',
        daysAgo: 3,
        durationSec: 198,
        summary:
          'Se repartió la preparación del stand para la feria: Tomás arma la demo en el tablet, Ana imprime el material y el equipo se turna en el stand en bloques de dos horas.',
        decisions: ['Turnos de dos horas en el stand.', 'La demo se muestra en un tablet, sin proyector.'],
        speakers: [
          { label: 'Yo', probableName: null },
          { label: 'Persona 1', probableName: 'Tomás' },
          { label: 'Persona 2', probableName: 'Ana' },
        ],
        turns: [
          { time: '00:03', speaker: 'Yo', text: 'Para la feria tenemos un stand chico, así que nada de proyector.' },
          { time: '00:15', speaker: 'Persona 1', text: 'Entonces armo la demo en el tablet, la dejo lista el jueves.' },
          { time: '00:29', speaker: 'Persona 2', text: 'Yo me encargo de imprimir los folletos y el pendón.' },
          { time: '00:44', speaker: 'Yo', text: 'Y hagamos turnos de dos horas para que nadie se canse.' },
        ],
        tasks: [
          { title: 'Armar la demo en el tablet', details: 'Versión sin conexión por si falla el wifi de la feria.', assignee: 'Tomás', dueInDays: 4, status: 'TODO' },
          { title: 'Imprimir folletos y pendón', details: 'Cotizar en dos imprentas.', assignee: 'Ana', dueInDays: 6, status: 'TODO' },
          { title: 'Armar la planilla de turnos del stand', details: 'Bloques de dos horas.', dueInDays: 5, status: 'PROPOSED' },
        ],
      },
    ],
  },
];
