import { join } from 'node:path';
import { z } from 'zod';
import { loadBoards } from './boards/registry.js';
import { loadConfig } from './config.js';
import { ClerkAccounts } from './mcp/accounts.js';
import { createMcpHttpServer } from './mcp/http-server.js';
import { TenantPool } from './mcp/tenant-pool.js';
import { UserDirectory } from './mcp/user-directory.js';

const optional = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value ? value : undefined));

const mcpEnv = z.object({
  MCP_PORT: z.coerce.number().int().min(1).max(65535).default(8790),
  MCP_HOST: z.string().default('127.0.0.1'),
  // Where people reach this server; connector addresses are built from it.
  MCP_PUBLIC_URL: z.url().default('http://127.0.0.1:8790'),
  MCP_DATA_DIR: z.string().default('./var/mcp'),
  MCP_MAX_USERS: z.coerce.number().int().min(1).max(10_000).default(200),
  MCP_SCAN_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(2),
  CLERK_PUBLISHABLE_KEY: optional.pipe(
    z
      .string()
      .regex(/^pk_(test|live)_/, 'must be a Clerk publishable key')
      .optional(),
  ),
  CLERK_SECRET_KEY: optional.pipe(
    z
      .string()
      .regex(/^sk_(test|live)_/, 'must be a Clerk secret key')
      .optional(),
  ),
});

const parsed = mcpEnv.safeParse(process.env);
if (!parsed.success) throw new Error(`Invalid configuration: ${z.prettifyError(parsed.error)}`);
const env = parsed.data;

if (Boolean(env.CLERK_PUBLISHABLE_KEY) !== Boolean(env.CLERK_SECRET_KEY)) {
  throw new Error('Set both CLERK_PUBLISHABLE_KEY and CLERK_SECRET_KEY, or neither.');
}
const publicUrl = env.MCP_PUBLIC_URL.replace(/\/+$/, '');
const accounts =
  env.CLERK_PUBLISHABLE_KEY && env.CLERK_SECRET_KEY
    ? new ClerkAccounts(env.CLERK_PUBLISHABLE_KEY, env.CLERK_SECRET_KEY, new URL(publicUrl).origin)
    : undefined;

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);
if (!LOOPBACK_HOSTS.has(env.MCP_HOST) && !accounts) {
  // Without sign-in anyone who finds the page could create accounts and run scans.
  throw new Error(
    `Refusing to listen on ${env.MCP_HOST} without Clerk sign-in. Set the CLERK_* keys.`,
  );
}

// Each person's KaziScout runs in-process: no port of its own, no schedule, no desktop.
const config = loadConfig({
  ...process.env,
  LOG_LEVEL: 'warn',
  ACCESS_TOKEN: '',
  SCAN_INTERVAL_MINUTES: '0',
  DESKTOP_ASSIST_ENABLED: 'false',
});

const log = (fields: Record<string, unknown>) =>
  process.stdout.write(`${JSON.stringify({ time: new Date().toISOString(), ...fields })}\n`);

const users = new UserDirectory(join(env.MCP_DATA_DIR, 'users.json'));
const tenants = new TenantPool({
  config,
  boards: loadBoards(),
  dataDir: env.MCP_DATA_DIR,
  scanSlots: env.MCP_SCAN_CONCURRENCY,
});
const server = createMcpHttpServer({
  users,
  tenants,
  publicUrl,
  accounts,
  maxUsers: env.MCP_MAX_USERS,
  log,
});

async function shutdown(signal: string): Promise<void> {
  log({ level: 'info', event: 'shutting_down', signal });
  server.close();
  await tenants.closeAll();
}
process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));

server.listen(env.MCP_PORT, env.MCP_HOST, () => {
  log({
    level: 'info',
    event: 'listening',
    url: publicUrl,
    sign_in: accounts ? 'clerk' : 'local',
    users: users.count(),
  });
});
