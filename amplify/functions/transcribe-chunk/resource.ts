import { defineFunction } from '@aws-amplify/backend';

export const transcribeChunk = defineFunction({
  name: 'transcribe-chunk',
  entry: './handler.ts',
  timeoutSeconds: 120,
  memoryMB: 512,
  resourceGroupName: 'data',
});
