import {
  AdminCreateUserCommand,
  AdminEnableUserCommand,
  AdminGetUserCommand,
  AdminSetUserPasswordCommand,
  AdminUpdateUserAttributesCommand,
  CognitoIdentityProviderClient,
  UserNotFoundException,
} from '@aws-sdk/client-cognito-identity-provider';
import { Amplify } from 'aws-amplify';
import { generateClient } from 'aws-amplify/data';
import { getAmplifyDataClientConfig } from '@aws-amplify/backend/function/runtime';
import { env } from '$amplify/env/demo-reset';
import type { Schema } from '../../data/resource';
import { DEMO_SEED, type SeedMeeting, type SeedProject, type SeedTask } from './seed';

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
const cognito = new CognitoIdentityProviderClient();

const DEMO_EMAIL = process.env.DEMO_EMAIL ?? '';
const DEMO_PASSWORD = process.env.DEMO_PASSWORD ?? '';
const USER_POOL_ID = process.env.USER_POOL_ID!;
// Dates of the sample data follow the day where the project is presented.
const TIME_ZONE = 'America/Santiago';

type ResetEvent = { mode?: 'account' | 'full' };

// The schedule runs every 10 minutes: the run that falls in this window of the day also puts the sample data back.
const DAILY_RESET_HOUR = 5;
function inDailyWindow() {
  const [hour, minute] = new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', hour12: false })
    .format(new Date())
    .split(':')
    .map(Number);
  return hour === DAILY_RESET_HOUR && minute < 10;
}

/** Makes sure the demo account exists, is enabled, keeps its email and has the published password. Returns its sub. */
async function restoreAccount(): Promise<string> {
  let sub: string | undefined;
  try {
    const user = await cognito.send(new AdminGetUserCommand({ UserPoolId: USER_POOL_ID, Username: DEMO_EMAIL }));
    sub = user.UserAttributes?.find((a) => a.Name === 'sub')?.Value;
    if (!user.Enabled) await cognito.send(new AdminEnableUserCommand({ UserPoolId: USER_POOL_ID, Username: DEMO_EMAIL }));
  } catch (error) {
    if (!(error instanceof UserNotFoundException)) throw error;
    // Someone deleted the account: it comes back (with a new sub, so its data is seeded again).
    const created = await cognito.send(
      new AdminCreateUserCommand({
        UserPoolId: USER_POOL_ID,
        Username: DEMO_EMAIL,
        MessageAction: 'SUPPRESS',
        UserAttributes: [
          { Name: 'email', Value: DEMO_EMAIL },
          { Name: 'email_verified', Value: 'true' },
        ],
      }),
    );
    sub = created.User?.Attributes?.find((a) => a.Name === 'sub')?.Value;
  }
  if (!sub) throw new Error('Demo account without sub');
  await cognito.send(
    new AdminUpdateUserAttributesCommand({
      UserPoolId: USER_POOL_ID,
      Username: DEMO_EMAIL,
      UserAttributes: [{ Name: 'email_verified', Value: 'true' }],
    }),
  );
  // Anyone signed in as the demo can change its password: it is set back on every run.
  await cognito.send(
    new AdminSetUserPasswordCommand({ UserPoolId: USER_POOL_ID, Username: DEMO_EMAIL, Password: DEMO_PASSWORD, Permanent: true }),
  );
  return sub;
}

type Row = { id: string };
type ListPage = { data: Row[]; nextToken?: string | null; errors?: unknown };
type Model = {
  list: (options: { filter: object; selectionSet: string[]; nextToken?: string | null; limit: number }) => Promise<ListPage>;
  delete: (key: { id: string }) => Promise<{ errors?: unknown }>;
};

// Every model that holds data of a user. Children first, so nothing points at a deleted parent meanwhile.
const MODELS = ['Activity', 'Task', 'TranscriptSegment', 'VoiceNote', 'ChatMessage', 'ApiToken', 'Meeting', 'Project'] as const;

async function deleteAll(owner: string) {
  const models = client.models as unknown as Record<string, Model>;
  const counts: Record<string, number> = {};
  for (const name of MODELS) {
    const rows: Row[] = [];
    let nextToken: string | null | undefined;
    do {
      const page = await models[name].list({ filter: { owner: { beginsWith: owner } }, selectionSet: ['id'], nextToken, limit: 1000 });
      if (page.errors) throw new Error(`${name}.list failed: ${JSON.stringify(page.errors)}`);
      rows.push(...page.data);
      nextToken = page.nextToken;
    } while (nextToken);
    for (const row of rows) {
      const { errors } = await models[name].delete({ id: row.id });
      if (errors) throw new Error(`${name}.delete failed: ${JSON.stringify(errors)}`);
    }
    counts[name] = rows.length;
  }
  return counts;
}

function localDay(offsetDays: number) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(new Date());
  const date = new Date(`${today}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

async function createTask(owner: string, projectId: string, meetingId: string | undefined, task: SeedTask) {
  const { errors } = await client.models.Task.create({
    owner,
    projectId,
    meetingId,
    title: task.title,
    details: task.details,
    assignee: task.assignee,
    dueDate: task.dueInDays === undefined ? undefined : localDay(task.dueInDays),
    status: task.status,
    source: meetingId ? 'MEETING' : 'USER',
  });
  if (errors) throw new Error(`Task.create failed: ${JSON.stringify(errors)}`);
}

function isDuplicate(errors: unknown) {
  return JSON.stringify(errors ?? '').includes('ConditionalCheckFailed');
}

/**
 * Creates one sample meeting with its tasks. A task the project already has (by title) is linked to the meeting
 * instead of created again. False if the meeting already existed.
 */
async function createMeeting(owner: string, projectId: string, id: string, meeting: SeedMeeting, existingTasks: Map<string, string>) {
  const startedAt = new Date(`${localDay(-meeting.daysAgo)}T14:00:00Z`).toISOString();
  const { data: saved, errors } = await client.models.Meeting.create({
    id,
    owner,
    projectId,
    title: meeting.title,
    status: 'DONE',
    startedAt,
    durationSec: meeting.durationSec,
    summary: meeting.summary,
    decisions: meeting.decisions,
    transcript: JSON.stringify({ speakers: meeting.speakers, turns: meeting.turns }),
  });
  if (!saved) {
    if (isDuplicate(errors)) return false;
    throw new Error(`Meeting.create failed: ${JSON.stringify(errors)}`);
  }
  for (const task of meeting.tasks) {
    const existingId = existingTasks.get(task.title);
    if (!existingId) {
      await createTask(owner, projectId, saved.id, task);
      continue;
    }
    const { errors: linkErrors } = await client.models.Task.update({ id: existingId, meetingId: saved.id });
    if (linkErrors) throw new Error(`Task.update failed: ${JSON.stringify(linkErrors)}`);
  }
  return true;
}

// Fixed ids: creating one that already exists fails, so overlapping runs cannot seed twice.
const projectId = (sub: string, index: number) => `demo-${sub}-${index}`;
const meetingId = (sub: string, index: number, meetingIndex: number) => `demo-${sub}-${index}-m${meetingIndex}`;

/** Creates one sample project with everything in it. False if it already existed. */
async function createProject(sub: string, index: number, project: SeedProject) {
  const owner = `${sub}::${sub}`;
  const { data: created, errors } = await client.models.Project.create({
    id: projectId(sub, index),
    owner,
    name: project.name,
    description: project.description,
  });
  if (!created) {
    if (isDuplicate(errors)) return false;
    throw new Error(`Project.create failed: ${JSON.stringify(errors)}`);
  }
  for (const task of project.tasks) await createTask(owner, created.id, undefined, task);
  for (const [meetingIndex, meeting] of project.meetings.entries()) {
    await createMeeting(owner, created.id, meetingId(sub, index, meetingIndex), meeting, new Map());
  }
  return true;
}

/** Returns false when another run got there first (the scheduled runs can overlap). */
async function seed(sub: string): Promise<boolean> {
  for (const [index, project] of DEMO_SEED.entries()) {
    if (!(await createProject(sub, index, project))) return false;
  }
  return true;
}

/** Title → id of the meetings or tasks of a project. */
async function titlesOf(model: 'Meeting' | 'Task', owner: string, projectIdValue: string) {
  const models = client.models as unknown as Record<string, { list: (options: object) => Promise<{ data: { id: string; title: string }[]; nextToken?: string | null }> }>;
  const titles = new Map<string, string>();
  let nextToken: string | null | undefined;
  do {
    const page = await models[model].list({
      filter: { owner: { beginsWith: owner }, projectId: { eq: projectIdValue } },
      selectionSet: ['id', 'title'],
      nextToken,
      limit: 1000,
    });
    page.data.forEach((row) => titles.set(row.title, row.id));
    nextToken = page.nextToken;
  } while (nextToken);
  return titles;
}

/**
 * Puts back sample projects and meetings a visitor deleted, leaving everything else as they left it.
 * A meeting comes back linked to the tasks the visitor kept (accepted ones survive a delete), creating only the missing ones.
 */
async function repair(sub: string) {
  const owner = `${sub}::${sub}`;
  const restored: string[] = [];
  for (const [index, project] of DEMO_SEED.entries()) {
    const { data: existing } = await client.models.Project.get({ id: projectId(sub, index) }, { selectionSet: ['id'] });
    if (!existing) {
      if (await createProject(sub, index, project)) restored.push(project.name);
      continue;
    }
    const meetingTitles = await titlesOf('Meeting', `${sub}::`, existing.id);
    const missing = project.meetings.map((meeting, meetingIndex) => ({ meeting, meetingIndex })).filter(({ meeting }) => !meetingTitles.has(meeting.title));
    if (!missing.length) continue;
    const taskTitles = await titlesOf('Task', `${sub}::`, existing.id);
    for (const { meeting, meetingIndex } of missing) {
      if (await createMeeting(owner, existing.id, meetingId(sub, index, meetingIndex), meeting, taskTitles)) restored.push(meeting.title);
    }
  }
  return restored;
}

/**
 * Keeps the public demo account usable for whoever tries it next: every 10 minutes the account itself
 * (password, enabled, email) and any sample project or meeting a visitor deleted; once a day (05:00 in Chile),
 * or whenever it has no projects left, all its data back to the sample. event.mode 'full' forces the data reset (for a manual run).
 */
export const handler = async (event: ResetEvent) => {
  if (!DEMO_EMAIL || !DEMO_PASSWORD) return { skipped: 'no demo account configured' };
  const sub = await restoreAccount();
  // Users sign in with their email, so Cognito generated a username equal to the sub.
  const owner = `${sub}::`;

  let reseed = event.mode === 'full' || inDailyWindow();
  if (!reseed) {
    const { data: projects } = await client.models.Project.list({ filter: { owner: { beginsWith: owner } }, selectionSet: ['id'], limit: 1000 });
    reseed = projects.length === 0;
  }
  if (!reseed) {
    const restored = await repair(sub);
    if (restored.length) console.log('Demo sample restored', { restored });
    return { account: 'restored', restored };
  }

  const deleted = await deleteAll(owner);
  if (!(await seed(sub))) return { account: 'restored', reseeded: false, reason: 'another run is seeding' };
  console.log('Demo account reset', { deleted });
  return { account: 'restored', reseeded: true, deleted };
};
