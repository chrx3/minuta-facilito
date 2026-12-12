import { defineFunction } from '@aws-amplify/backend';

export const startProcessing = defineFunction({
  name: 'start-processing',
  entry: './handler.ts',
  timeoutSeconds: 30,
  resourceGroupName: 'data',
});
