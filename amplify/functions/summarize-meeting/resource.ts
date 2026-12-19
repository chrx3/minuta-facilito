import { defineFunction } from '@aws-amplify/backend';

export const summarizeMeeting = defineFunction({
  name: 'summarize-meeting',
  entry: './handler.ts',
  // A long meeting takes one call per part plus the merge (see handler.ts).
  timeoutSeconds: 900,
  memoryMB: 512,
  resourceGroupName: 'data',
});
