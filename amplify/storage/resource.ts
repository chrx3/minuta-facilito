import { defineStorage } from '@aws-amplify/backend';

// Each user writes audio chunks only under their own Cognito identity folder:
// meetings/{identityId}/{meetingId}/{chunkIndex}-{mic|sys}.wav
export const storage = defineStorage({
  name: 'minutaAudio',
  access: (allow) => ({
    'meetings/{entity_id}/*': [allow.entity('identity').to(['read', 'write', 'delete'])],
  }),
});
