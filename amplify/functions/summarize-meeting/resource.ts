import { defineFunction } from '@aws-amplify/backend';

export const summarizeMeeting = defineFunction({
  name: 'summarize-meeting',
  entry: './handler.ts',
  timeoutSeconds: 180,
  memoryMB: 512,
  resourceGroupName: 'data',
});
