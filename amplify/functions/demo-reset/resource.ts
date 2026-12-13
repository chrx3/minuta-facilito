import { defineFunction } from '@aws-amplify/backend';

// The public demo account of the login screen. Its credentials come from the branch's build environment
// (the same ones the web bundle gets); where they are not set, such as a sandbox, the function does nothing.
// Read through globalThis: this file is also type-checked with the web app, which has no Node types.
const buildEnv = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};

export const demoReset = defineFunction({
  name: 'demo-reset',
  entry: './handler.ts',
  timeoutSeconds: 120,
  resourceGroupName: 'data',
  environment: {
    DEMO_EMAIL: buildEnv.VITE_DEMO_EMAIL ?? '',
    DEMO_PASSWORD: buildEnv.VITE_DEMO_PASSWORD ?? '',
  },
});
