import { defineFunction } from '@aws-amplify/backend';

export const summarizeMeeting = defineFunction({
  name: 'summarize-meeting',
  entry: './handler.ts',
  // Two model calls in the worst case: the full minuta, then the summary alone.
  timeoutSeconds: 300,
  memoryMB: 512,
  resourceGroupName: 'data',
});
