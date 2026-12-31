import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';

/** Account ids become file names, so they are limited to characters that are safe in a path. */
export const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface McpUser {
  /** The sign-in provider's user id (a Clerk user id when hosted). */
  id: string;
  name: string;
  createdAt: string;
}

const storedUser = z.object({
  id: z.string().regex(ACCOUNT_ID),
  name: z.string().min(1).max(120),
  tokenSha256: z.string().regex(/^[0-9a-f]{64}$/),
  createdAt: z.string(),
});
const storedUsers = z.array(storedUser);
type StoredUser = z.infer<typeof storedUser>;

// Tokens are 32 random bytes, so a plain SHA-256 is enough to keep them unreadable at rest;
// a slow password hash would only add latency to every MCP request.
function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * The people who use the hosted MCP server, kept in one JSON file. Each person has one connector
 * token at a time; only its hash is stored, so the file never holds a usable secret.
 */
export class UserDirectory {
  private readonly byId = new Map<string, StoredUser>();
  private readonly idByTokenHash = new Map<string, string>();

  constructor(private readonly path: string) {
    if (!existsSync(path)) return;
    for (const user of storedUsers.parse(JSON.parse(readFileSync(path, 'utf8')))) {
      this.byId.set(user.id, user);
      this.idByTokenHash.set(user.tokenSha256, user.id);
    }
  }

  has(id: string): boolean {
    return this.byId.has(id);
  }

  /**
   * Gives a person a new connector token, switching off any earlier one. The token is returned
   * once and never stored, so a lost address is replaced, not recovered.
   */
  issue(account: { id: string; name: string }, now: Date): { user: McpUser; token: string } {
    if (!ACCOUNT_ID.test(account.id))
      throw new Error('Account id has characters a file name cannot hold');
    const previous = this.byId.get(account.id);
    if (previous) this.idByTokenHash.delete(previous.tokenSha256);

    const token = randomBytes(32).toString('base64url');
    const user: StoredUser = {
      id: account.id,
      name: account.name.trim().slice(0, 120) || 'there',
      tokenSha256: hashToken(token),
      createdAt: previous?.createdAt ?? now.toISOString(),
    };
    this.byId.set(user.id, user);
    this.idByTokenHash.set(user.tokenSha256, user.id);
    this.save();
    return { user: toPublic(user), token };
  }

  findByToken(token: string): McpUser | undefined {
    const id = this.idByTokenHash.get(hashToken(token));
    const user = id ? this.byId.get(id) : undefined;
    return user ? toPublic(user) : undefined;
  }

  count(): number {
    return this.byId.size;
  }

  private save(): void {
    mkdirSync(dirname(this.path), { recursive: true });
    // Write then rename, so a crash mid-write never leaves a half-written user list.
    const temporary = `${this.path}.tmp`;
    writeFileSync(temporary, JSON.stringify([...this.byId.values()], null, 2), { mode: 0o600 });
    renameSync(temporary, this.path);
  }
}

function toPublic(user: StoredUser): McpUser {
  return { id: user.id, name: user.name, createdAt: user.createdAt };
}
