import { createClerkClient, verifyToken } from '@clerk/backend';

/** A signed-in person, as the sign-in provider vouches for them. */
export interface Account {
  id: string;
  name: string;
}

/** Turns a browser session token into the person it belongs to. */
export interface AccountVerifier {
  /** Public settings the sign-in page needs. */
  readonly publishableKey: string;
  /** The provider's browser script host, such as example.clerk.accounts.dev. */
  readonly frontendApi: string;
  /** Returns the account, or undefined when the token is missing, expired or forged. */
  verify(sessionToken: string): Promise<Account | undefined>;
}

/** Reads the Frontend API host that Clerk encodes inside every publishable key. */
export function frontendApiFromPublishableKey(publishableKey: string): string {
  const encoded = /^pk_(test|live)_(.+)$/.exec(publishableKey)?.[2];
  const host = encoded ? Buffer.from(encoded, 'base64').toString('utf8').replace(/\$$/, '') : '';
  if (!/^[a-z0-9.-]+$/i.test(host))
    throw new Error('CLERK_PUBLISHABLE_KEY is not a Clerk publishable key');
  return host;
}

/** Sign-in through Clerk. Session tokens are checked against Clerk's keys and this site's origin. */
export class ClerkAccounts implements AccountVerifier {
  readonly frontendApi: string;
  private readonly client;

  constructor(
    readonly publishableKey: string,
    private readonly secretKey: string,
    private readonly origin: string,
  ) {
    this.frontendApi = frontendApiFromPublishableKey(publishableKey);
    this.client = createClerkClient({ secretKey, publishableKey });
  }

  async verify(sessionToken: string): Promise<Account | undefined> {
    let userId: string;
    try {
      // authorizedParties rejects tokens minted for another site using the same Clerk app.
      const claims = await verifyToken(sessionToken, {
        secretKey: this.secretKey,
        authorizedParties: [this.origin],
      });
      userId = claims.sub;
    } catch {
      return undefined;
    }
    const user = await this.client.users.getUser(userId);
    const name = user.fullName ?? user.primaryEmailAddress?.emailAddress ?? 'there';
    return { id: userId, name };
  }
}
