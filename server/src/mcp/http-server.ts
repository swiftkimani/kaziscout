import {
  createServer,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
  type ServerResponse,
} from 'node:http';
import {
  hostHeaderValidation,
  toNodeHandler,
  type NodeMcpRequestHandler,
} from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import type { AccountVerifier } from './accounts.js';
import { clerkPage, joinDone, joinForm, pageSecurityPolicy, SCREENS } from './join-page.js';
import type { TenantPool } from './tenant-pool.js';
import { createKaziServer } from './tools.js';
import type { McpUser, UserDirectory } from './user-directory.js';

export interface McpHttpOptions {
  users: UserDirectory;
  tenants: TenantPool;
  /** Public base address, such as https://kazi.example.com. Connector links are built from it. */
  publicUrl: string;
  /** Hosted mode signs people in through this. Without it the server runs in local mode. */
  accounts?: AccountVerifier;
  /** Most people the server will take on; existing people can always get a new address. */
  maxUsers: number;
  log: (fields: Record<string, unknown>) => void;
  now?: () => Date;
}

const MAX_FORM_BYTES = 4 * 1024;
const ADDRESSES_PER_HOUR = 10;
const HOUR_MS = 60 * 60 * 1000;

/** Reads a token from /mcp/<token> (claude.ai connectors) or an Authorization header (Claude Code). */
function readToken(request: IncomingMessage, path: string): string | undefined {
  const fromPath = /^\/mcp\/([A-Za-z0-9_-]{20,100})\/?$/.exec(path)?.[1];
  if (fromPath) return fromPath;
  if (path !== '/mcp') return undefined;
  return /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
}

async function readForm(request: IncomingMessage): Promise<URLSearchParams | undefined> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_FORM_BYTES) return undefined;
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

function send(
  response: ServerResponse,
  status: number,
  type: string,
  body: string | Buffer,
  headers: OutgoingHttpHeaders = {},
): void {
  response.writeHead(status, {
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
    ...headers,
  });
  response.end(body);
}

function sendError(response: ServerResponse, status: number, code: string, message: string): void {
  send(response, status, 'application/json', JSON.stringify({ error: { code, message } }));
}

/** Counts attempts per key over the last hour; true while the key is under the limit. */
function hourlyLimiter(limit: number, now: () => Date): (key: string) => boolean {
  const attempts = new Map<string, number[]>();
  return (key) => {
    const time = now().getTime();
    const recent = (attempts.get(key) ?? []).filter((at) => at > time - HOUR_MS);
    if (recent.length >= limit) {
      attempts.set(key, recent);
      return false;
    }
    recent.push(time);
    attempts.set(key, recent);
    return true;
  };
}

/**
 * The hosted MCP server: a sign-in page that issues personal connector addresses, and the MCP
 * endpoint that routes each request to that person's own KaziScout.
 */
export function createMcpHttpServer(options: McpHttpOptions): Server {
  const { users, tenants, publicUrl, accounts, maxUsers, log } = options;
  const now = options.now ?? (() => new Date());
  const handlers = new Map<string, NodeMcpRequestHandler>();
  const isUnderLimit = hourlyLimiter(ADDRESSES_PER_HOUR, now);
  const pagePolicy = pageSecurityPolicy(accounts?.frontendApi);
  const sendPage = (response: ServerResponse, status: number, html: string) =>
    send(response, status, 'text/html; charset=utf-8', html, {
      'content-security-policy': pagePolicy,
    });
  const validateHost = hostHeaderValidation([
    new URL(publicUrl).hostname,
    'localhost',
    '127.0.0.1',
  ]);

  const handlerFor = async (user: McpUser): Promise<NodeMcpRequestHandler> => {
    const cached = handlers.get(user.id);
    if (cached) return cached;
    const tenant = await tenants.get(user.id);
    const handler = toNodeHandler(
      createMcpHandler(() =>
        createKaziServer({ call: tenant.call, scans: tenant.scans, personName: user.name }),
      ),
      {
        onerror: (error) =>
          log({
            level: 'error',
            event: 'mcp_handler_failed',
            user_id: user.id,
            error: error.message,
          }),
      },
    );
    handlers.set(user.id, handler);
    return handler;
  };

  /** Gives an account a fresh connector address, or says why not. */
  const issueAddress = (account: { id: string; name: string }) => {
    if (!users.has(account.id) && users.count() >= maxUsers) return undefined;
    const { user, token } = users.issue(account, now());
    // The new address replaces the old one, so drop the cached handler bound to the old name.
    handlers.delete(user.id);
    log({ level: 'info', event: 'connector_issued', user_id: user.id, users: users.count() });
    return { user, connectorUrl: `${publicUrl}/mcp/${token}` };
  };

  // Hosted mode: the browser proves who it is with a Clerk session token.
  const connector = async (
    request: IncomingMessage,
    response: ServerResponse,
    verifier: AccountVerifier,
  ) => {
    const sessionToken = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
    const account = sessionToken ? await verifier.verify(sessionToken) : undefined;
    if (!account)
      return sendError(
        response,
        401,
        'AUTH_REQUIRED',
        'Your sign-in has expired. Sign in again, then retry.',
      );
    if (!isUnderLimit(account.id)) {
      return sendError(
        response,
        429,
        'RATE_LIMITED',
        'You have made several addresses in the last hour. Try again later.',
      );
    }
    const issued = issueAddress(account);
    if (!issued)
      return sendError(
        response,
        503,
        'FULL',
        'KaziScout is full right now. Please try again tomorrow.',
      );
    send(
      response,
      201,
      'application/json',
      JSON.stringify({ data: { connectorUrl: issued.connectorUrl, name: issued.user.name } }),
    );
  };

  // Local mode, on this computer only: sign up by name.
  const join = async (request: IncomingMessage, response: ServerResponse) => {
    const form = await readForm(request);
    const name = form?.get('name')?.trim() ?? '';
    const refuse = (status: number, error: string) =>
      sendPage(response, status, joinForm({ error, name }));
    if (!form) return refuse(413, 'That form was too large. Please try again.');
    if (!isUnderLimit(request.socket.remoteAddress ?? 'local'))
      return refuse(429, 'Too many sign-ups. Try again in an hour.');
    if (!name || name.length > 80) return refuse(400, 'Enter your name, up to 80 characters.');
    const issued = issueAddress({ id: crypto.randomUUID(), name });
    if (!issued) return refuse(503, 'KaziScout is full right now.');
    sendPage(
      response,
      201,
      joinDone({ name: issued.user.name, connectorUrl: issued.connectorUrl }),
    );
  };

  const route = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    if (!validateHost(request, response)) return;
    const path = (request.url ?? '/').split('?')[0] ?? '/';

    if (path === '/health')
      return send(response, 200, 'application/json', JSON.stringify({ status: 'ok' }));
    if (path === '/' && request.method === 'GET') {
      return sendPage(response, 200, accounts ? clerkPage(accounts) : joinForm());
    }
    const screen = request.method === 'GET' && /^\/screens\/([a-z-]+\.webp)$/.exec(path)?.[1];
    if (screen) {
      const image = SCREENS.get(screen);
      if (image)
        return send(response, 200, 'image/webp', image, {
          'cache-control': 'public, max-age=86400',
        });
    }
    if (path === '/connector' && request.method === 'POST' && accounts)
      return connector(request, response, accounts);
    if (path === '/join' && request.method === 'POST' && !accounts) return join(request, response);

    if (path === '/mcp' || path.startsWith('/mcp/')) {
      const token = readToken(request, path);
      const user = token ? users.findByToken(token) : undefined;
      if (!user) {
        return sendError(
          response,
          401,
          'AUTH_REQUIRED',
          'This connector address is not valid. Get a new one from the sign-in page.',
        );
      }
      const started = Date.now();
      await (
        await handlerFor(user)
      )(request, response);
      // The path holds the token, so only the user id is logged.
      log({
        level: 'info',
        event: 'mcp_request',
        user_id: user.id,
        method: request.method,
        status: response.statusCode,
        duration_ms: Date.now() - started,
      });
      return;
    }
    sendError(response, 404, 'NOT_FOUND', 'Nothing here.');
  };

  return createServer((request, response) => {
    route(request, response).catch((error: unknown) => {
      log({
        level: 'error',
        event: 'request_failed',
        error: error instanceof Error ? error.message : String(error),
      });
      if (!response.headersSent) {
        sendError(response, 500, 'INTERNAL', 'Something went wrong on our side. Please try again.');
      } else {
        response.end();
      }
    });
  });
}
