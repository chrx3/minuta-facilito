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
import { DEMO_SEED, type SeedTask } from './seed';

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

/** Returns false when another run got there first (the scheduled runs can overlap). */
async function seed(sub: string): Promise<boolean> {
  const owner = `${sub}::${sub}`;
  for (const [index, project] of DEMO_SEED.entries()) {
    // Fixed ids: creating one that already exists fails, so two overlapping runs cannot seed twice.
    const { data: created, errors } = await client.models.Project.create({
      id: `demo-${sub}-${index}`,
      owner,
      name: project.name,
      description: project.description,
    });
    if (!created) {
      if (JSON.stringify(errors).includes('ConditionalCheckFailed')) return false;
      throw new Error(`Project.create failed: ${JSON.stringify(errors)}`);
    }
    for (const task of project.tasks) await createTask(owner, created.id, undefined, task);
    for (const meeting of project.meetings) {
      const startedAt = new Date(`${localDay(-meeting.daysAgo)}T14:00:00Z`).toISOString();
      const { data: savedMeeting, errors: meetingErrors } = await client.models.Meeting.create({
        owner,
        projectId: created.id,
        title: meeting.title,
        status: 'DONE',
        startedAt,
        durationSec: meeting.durationSec,
        summary: meeting.summary,
        decisions: meeting.decisions,
        transcript: JSON.stringify({ speakers: meeting.speakers, turns: meeting.turns }),
      });
      if (!savedMeeting) throw new Error(`Meeting.create failed: ${JSON.stringify(meetingErrors)}`);
      for (const task of meeting.tasks) await createTask(owner, created.id, savedMeeting.id, task);
    }
  }
  return true;
}

/**
 * Keeps the public demo account usable for whoever tries it next: every 10 minutes the account itself
 * (password, enabled, email), and once a day (05:00 in Chile), or whenever it has no projects left, its data
 * back to the sample. event.mode 'full' forces the data reset (for a manual run).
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
  if (!reseed) return { account: 'restored' };

  const deleted = await deleteAll(owner);
  if (!(await seed(sub))) return { account: 'restored', reseeded: false, reason: 'another run is seeding' };
  console.log('Demo account reset', { deleted });
  return { account: 'restored', reseeded: true, deleted };
};
