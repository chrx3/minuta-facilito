import { defineFunction } from '@aws-amplify/backend';

export const speakMeeting = defineFunction({
  name: 'speak-meeting',
  entry: './handler.ts',
  timeoutSeconds: 30,
  memoryMB: 512,
  resourceGroupName: 'data',
});
