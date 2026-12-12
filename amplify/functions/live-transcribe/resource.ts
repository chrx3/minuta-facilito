import { defineFunction } from '@aws-amplify/backend';

export const liveTranscribe = defineFunction({
  name: 'live-transcribe',
  entry: './handler.ts',
  timeoutSeconds: 90,
  memoryMB: 512,
  resourceGroupName: 'data',
});
