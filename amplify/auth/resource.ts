import { defineAuth, secret } from '@aws-amplify/backend';
import { preSignUp } from './pre-sign-up/resource';

// Where Cognito may send the browser back after signing in or out with Google: the local dev server and the
// deployed app. Each environment's Cognito domain must also be an authorized redirect URI in the Google client
// (https://<domain>/oauth2/idpresponse, the domain is in amplify_outputs.json under auth.oauth.domain).
const APP_URLS = [
  'http://localhost:5173/',
  'https://main.d32v0mfvwuzke0.amplifyapp.com/',
  'https://meet.chrsx3.com/',
];

export const auth = defineAuth({
  loginWith: {
    email: true,
    externalProviders: {
      google: {
        clientId: secret('GOOGLE_CLIENT_ID'),
        clientSecret: secret('GOOGLE_CLIENT_SECRET'),
        scopes: ['openid', 'email', 'profile'],
        attributeMapping: { email: 'email', fullname: 'name' },
      },
      callbackUrls: APP_URLS,
      logoutUrls: APP_URLS,
    },
  },
  triggers: { preSignUp },
  access: (allow) => [allow.resource(preSignUp).to(['listUsers', 'manageProviderForUser'])],
});
