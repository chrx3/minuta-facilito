import type { PreSignUpTriggerHandler } from 'aws-lambda';
import { AdminLinkProviderForUserCommand, CognitoIdentityProviderClient, ListUsersCommand } from '@aws-sdk/client-cognito-identity-provider';

const cognito = new CognitoIdentityProviderClient();

/**
 * Someone who first signed up with their email and later signs in with Google (same address) lands in their
 * existing account: the Google identity is linked to it instead of becoming a second, empty user.
 * Cognito only reports a verified email from Google, so an address cannot be claimed this way.
 */
export const handler: PreSignUpTriggerHandler = async (event) => {
  if (event.triggerSource !== 'PreSignUp_ExternalProvider') return event;
  const email = event.request.userAttributes.email?.toLowerCase();
  // The federated username is "<provider>_<subject>", e.g. "google_1234567890".
  const [provider, ...rest] = event.userName.split('_');
  const subject = rest.join('_');
  if (!email || !subject || /["\\]/.test(email)) return event;

  const { Users = [] } = await cognito.send(
    new ListUsersCommand({ UserPoolId: event.userPoolId, Filter: `email = "${email}"`, Limit: 10 }),
  );
  // Only an account that signs in with a password (not another federated user) is a link target.
  const existing = Users.find((user) => user.UserStatus !== 'EXTERNAL_PROVIDER' && user.Username);
  if (!existing) return event;

  await cognito.send(
    new AdminLinkProviderForUserCommand({
      UserPoolId: event.userPoolId,
      DestinationUser: { ProviderName: 'Cognito', ProviderAttributeValue: existing.Username },
      SourceUser: {
        ProviderName: provider.charAt(0).toUpperCase() + provider.slice(1),
        ProviderAttributeName: 'Cognito_Subject',
        ProviderAttributeValue: subject,
      },
    }),
  );
  console.log('Linked a Google sign-in to an existing account');
  return event;
};
