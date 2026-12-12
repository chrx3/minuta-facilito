import { defineFunction } from '@aws-amplify/backend';

export const chatSend = defineFunction({
  name: 'chat-send',
  entry: './handler.ts',
  timeoutSeconds: 15,
  resourceGroupName: 'data',
});
