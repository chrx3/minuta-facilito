import { defineFunction } from '@aws-amplify/backend';

export const issueApiToken = defineFunction({
  name: 'issue-api-token',
  entry: './handler.ts',
  timeoutSeconds: 15,
  resourceGroupName: 'data',
});
