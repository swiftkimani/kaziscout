import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { get, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { frontendApiFromPublishableKey, type AccountVerifier } from '../src/mcp/accounts.js';
import { createMcpHttpServer } from '../src/mcp/http-server.js';
import { isScannable, loadBoards, type Board } from '../src/boards/registry.js';
import {
  clerkPage,
  pageSecurityPolicy,
  scriptJson,
  sourcesByPlace,
  tokenValue,
} from '../src/mcp/join-page.js';
import { ScanRunner, ScanSlots, TenantPool, type ApiCall } from '../src/mcp/tenant-pool.js';
import { UserDirectory } from '../src/mcp/user-directory.js';

const NOW = new Date('2026-12-31T18:00:00Z');

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'kazi-mcp-'));
});
afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

describe('UserDirectory', () => {
  it('finds a person by the token it issued, and only by that token', () => {
    const users = new UserDirectory(join(dataDir, 'users.json'));
    const { user, token } = users.issue({ id: 'user_abc', name: 'Amina' }, NOW);
    expect(users.findByToken(token)).toEqual(user);
    expect(users.findByToken('not-the-token')).toBeUndefined();
  });

  it('switches off the old address when a new one is issued', () => {
    const users = new UserDirectory(join(dataDir, 'users.json'));
    const first = users.issue({ id: 'user_abc', name: 'Amina' }, NOW);
    const second = users.issue({ id: 'user_abc', name: 'Amina' }, NOW);
    expect(users.findByToken(first.token)).toBeUndefined();
    expect(users.findByToken(second.token)?.id).toBe('user_abc');
    expect(users.count()).toBe(1);
  });

  it('keeps people across restarts without storing their tokens', () => {
    const path = join(dataDir, 'users.json');
    const { token } = new UserDirectory(path).issue({ id: 'user_abc', name: 'Amina' }, NOW);
    expect(new UserDirectory(path).findByToken(token)?.name).toBe('Amina');
  });

  it('refuses an account id that could escape the data folder', () => {
    const users = new UserDirectory(join(dataDir, 'users.json'));
    expect(() => users.issue({ id: '../../etc/passwd', name: 'X' }, NOW)).toThrow();
  });
});

describe('frontendApiFromPublishableKey', () => {
  it('reads the Clerk host encoded in the key', () => {
    const key = `pk_test_${Buffer.from('noble-cat-12.clerk.accounts.dev$').toString('base64')}`;
    expect(frontendApiFromPublishableKey(key)).toBe('noble-cat-12.clerk.accounts.dev');
  });

  it('rejects something that is not a publishable key', () => {
    expect(() => frontendApiFromPublishableKey('sk_test_abc')).toThrow();
  });
});

describe('clerkPage', () => {
  it("loads Clerk's sign-in screens before the Clerk script that mounts them", () => {
    const html = clerkPage({
      publishableKey: 'pk_test_x',
      frontendApi: 'example.clerk.accounts.dev',
    });
    const ui = html.indexOf(
      'https://example.clerk.accounts.dev/npm/@clerk/ui@1/dist/ui.browser.js',
    );
    const core = html.indexOf(
      'https://example.clerk.accounts.dev/npm/@clerk/clerk-js@6/dist/clerk.browser.js',
    );
    expect(ui).toBeGreaterThan(-1);
    expect(core).toBeGreaterThan(ui);
    expect(html).toContain('ClerkUI: window.__internal_ClerkUICtor');
  });

  it("dresses Clerk in the web app's own colours", () => {
    const html = clerkPage({
      publishableKey: 'pk_test_x',
      frontendApi: 'example.clerk.accounts.dev',
    });
    expect(tokenValue('--primary')).toMatch(/^#[0-9a-f]{6}$/i);
    expect(html).toContain(`"colorPrimary":"${tokenValue('--primary')}"`);
  });

  it('runs only its own inline script, allowed by hash, with no inline event handlers', () => {
    const html = clerkPage({
      publishableKey: 'pk_test_x',
      frontendApi: 'example.clerk.accounts.dev',
    });
    const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
    expect(inline).toHaveLength(1);
    const hash = createHash('sha256')
      .update(inline[0] ?? '')
      .digest('base64');
    const policy = pageSecurityPolicy('example.clerk.accounts.dev');
    expect(policy).toContain(
      `script-src 'sha256-${hash}' https://example.clerk.accounts.dev https://challenges.cloudflare.com;`,
    );
    expect(policy).toContain("frame-ancestors 'none'");
    expect(html).not.toMatch(/\son[a-z]+=/i);
  });

  it('writes page settings that cannot close their script element', () => {
    const json = scriptJson({ text: '</script><script>alert(1)</script>' });
    expect(json).not.toContain('<');
    expect(JSON.parse(json)).toEqual({ text: '</script><script>alert(1)</script>' });
  });

  it('lists every scanned source once, Africa-wide first and remote boards last', () => {
    const boards = loadBoards();
    const groups = sourcesByPlace(boards);
    const listed = groups.flatMap((group) => group.names);
    expect(listed).toHaveLength(boards.filter(isScannable).length);
    expect(new Set(listed).size).toBe(listed.length);
    expect(groups[0]?.place).toBe('Across Africa');
    expect(groups.at(-1)?.place).toBe('Remote jobs');
    expect(groups.map((group) => group.place)).toContain('Kenya');
  });
});

describe('ScanRunner', () => {
  it('runs one scan at a time, then rests before the next', async () => {
    let finish: (value: unknown) => void = () => {};
    const call: ApiCall = async <T>() =>
      new Promise<T>((resolve) => {
        finish = resolve as (value: unknown) => void;
      });
    let clock = NOW;
    const scans = new ScanRunner(call, () => clock, new ScanSlots(2));

    expect(scans.start().status).toBe('started');
    expect(scans.start().status).toBe('running');

    finish({
      data: [
        { boardId: 'a', startedAt: '', durationMs: 1, outcome: 'ok', jobsFound: 9, jobsNew: 4 },
        { boardId: 'b', startedAt: '', durationMs: 1, outcome: 'error', jobsFound: 0, jobsNew: 0 },
      ],
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const resting = scans.start();
    expect(resting).toMatchObject({
      status: 'resting',
      lastScan: { sources: 2, failedSources: 1, newJobs: 4 },
    });

    clock = new Date(NOW.getTime() + 11 * 60 * 1000);
    expect(scans.start().status).toBe('started');
  });

  it('queues scans beyond the server-wide limit and starts them in order', async () => {
    const finishers: ((value: unknown) => void)[] = [];
    const call: ApiCall = async <T>() =>
      new Promise<T>((resolve) => {
        finishers.push(resolve as (value: unknown) => void);
      });
    const slots = new ScanSlots(1);
    const [amina, baraka, chao] = [1, 2, 3].map(() => new ScanRunner(call, () => NOW, slots));

    expect(amina?.start().status).toBe('started');
    expect(baraka?.start()).toMatchObject({ status: 'queued', placeInQueue: 1 });
    expect(chao?.start()).toMatchObject({ status: 'queued', placeInQueue: 2 });
    expect(finishers).toHaveLength(1);

    finishers[0]?.({ data: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(baraka?.start().status).toBe('running');
    expect(chao?.start()).toMatchObject({ status: 'queued', placeInQueue: 1 });
    expect(finishers).toHaveLength(2);
  });

  it('refuses a scan limit below one', () => {
    expect(() => new ScanSlots(0)).toThrow(RangeError);
  });
});

describe('TenantPool', () => {
  it('asks a source once when two people scan, and stores its jobs for each of them', async () => {
    const feed = readFileSync(new URL('./fixtures/plain-jobs.rss', import.meta.url), 'utf8');
    const asked: string[] = [];
    const board: Board = {
      id: 'example-board',
      name: 'Example Board',
      url: 'https://jobs.example.com',
      countries: ['ZW'],
      category: 'general',
      language: 'en',
      access: { type: 'rss', feedUrl: 'https://jobs.example.com/feed/' },
      status: 'live',
      checkedAt: '2027-01-01',
    };
    const tenants = new TenantPool({
      config: loadConfig({ LOG_LEVEL: 'silent', LIGHT_DATA: 'true' }),
      boards: [board],
      dataDir,
      fetchText: (url) => {
        asked.push(url);
        return Promise.resolve(feed);
      },
    });
    try {
      for (const person of ['amina', 'baraka']) {
        const tenant = await tenants.get(person);
        const { data } = await tenant.call<{ data: { outcome: string; jobsNew: number }[] }>(
          'POST',
          '/v1/scans',
        );
        expect(data[0]?.outcome).toBe('ok');
        expect(data[0]?.jobsNew).toBeGreaterThan(0);
      }
      expect(asked).toEqual(['https://jobs.example.com/feed/']);
    } finally {
      await tenants.closeAll();
    }
  });

  it('fetches a page a person adds for them, not from what another person read', async () => {
    const asked: string[] = [];
    const page =
      '<title>Data Analyst</title><main><h1>Data Analyst</h1><p>Acme is hiring a data analyst in Nairobi to keep county health reporting accurate.</p></main>';
    const tenants = new TenantPool({
      config: loadConfig({ LOG_LEVEL: 'silent' }),
      boards: [],
      dataDir,
      fetchText: (url) => {
        asked.push(url);
        return Promise.resolve(page);
      },
    });
    // An address written as a number is checked without a DNS lookup.
    const posting = 'https://93.184.216.34/jobs/1';
    try {
      for (const person of ['amina', 'baraka']) {
        const tenant = await tenants.get(person);
        await tenant.call('POST', '/v1/jobs', { url: posting });
      }
      expect(asked).toEqual([posting, posting]);
    } finally {
      await tenants.closeAll();
    }
  });
});

/** Sends one MCP request and returns the JSON-RPC message from the streamed reply. */
async function mcp(url: string, method: string, params: object = {}) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const text = await response.text();
  const data = text.split('\n').find((line) => line.startsWith('data: '));
  return { status: response.status, message: data ? JSON.parse(data.slice(6)) : undefined };
}

describe('MCP HTTP server', () => {
  let server: Server;
  let base: string;
  let tenants: TenantPool;

  async function start(accounts?: AccountVerifier) {
    const config = loadConfig({ LOG_LEVEL: 'silent' });
    tenants = new TenantPool({ config, boards: [], dataDir });
    const users = new UserDirectory(join(dataDir, 'users.json'));
    server = createMcpHttpServer({
      users,
      tenants,
      publicUrl: 'http://127.0.0.1',
      accounts,
      maxUsers: 5,
      log: () => {},
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  afterEach(async () => {
    server.close();
    await tenants.closeAll();
  });

  /** Connector addresses are built from publicUrl; point them at the test port instead. */
  const atTestPort = (connectorUrl: string) => `${base}${new URL(connectorUrl).pathname}`;

  it('gives a local sign-up a connector that lists the KaziScout tools', async () => {
    await start();
    const page = await fetch(`${base}/`);
    expect(page.headers.get('content-security-policy')).toContain("script-src 'none'");
    expect(await page.text()).toContain('<img src="/screens/today.webp" width="1240" height="677"');
    const screen = await fetch(`${base}/screens/today.webp`);
    expect(screen.headers.get('content-type')).toBe('image/webp');
    expect(
      Buffer.from(await screen.arrayBuffer())
        .subarray(8, 12)
        .toString(),
    ).toBe('WEBP');
    expect((await fetch(`${base}/screens/missing.webp`)).status).toBe(404);
    const joined = await fetch(`${base}/join`, {
      method: 'POST',
      body: new URLSearchParams({ name: 'Amina' }),
    });
    expect(joined.headers.get('content-security-policy')).toContain("default-src 'none'");
    const html = await joined.text();
    const connector = atTestPort(
      /http:\/\/127\.0\.0\.1\/mcp\/[A-Za-z0-9_-]+/.exec(html)?.[0] ?? '',
    );

    const { message } = await mcp(connector, 'tools/list');
    const names = message.result.tools.map((tool: { name: string }) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining(['kazi_today', 'kazi_show_job', 'kazi_save_assessment']),
    );

    const profile = await mcp(connector, 'tools/call', { name: 'kazi_get_profile', arguments: {} });
    expect(profile.message.result.content[0].text).toContain('No profile yet');

    const prompts = await mcp(connector, 'prompts/list');
    const promptNames = prompts.message.result.prompts.map(
      (prompt: { name: string }) => prompt.name,
    );
    expect(promptNames).toEqual(
      expect.arrayContaining([
        'assess_job',
        'scam_check',
        'write_cover_letter',
        'learning_plan_2027',
      ]),
    );

    expect(promptNames).toContain('check_message');

    const fromLink = await mcp(connector, 'prompts/get', {
      name: 'assess_job',
      arguments: { job: 'https://boards.greenhouse.io/example/jobs/1' },
    });
    const text = fromLink.message.result.messages[0].content.text as string;
    expect(text).toContain('kazi_add_job');
    expect(text).toContain('never invent');
  });

  it('checks a pasted job message for fee-scam signs without storing it', async () => {
    await start();
    const html = await (
      await fetch(`${base}/join`, { method: 'POST', body: new URLSearchParams({ name: 'Baraka' }) })
    ).text();
    const connector = atTestPort(
      /http:\/\/127\.0\.0\.1\/mcp\/[A-Za-z0-9_-]+/.exec(html)?.[0] ?? '',
    );
    const check = async (text: string) => {
      const { message } = await mcp(connector, 'tools/call', {
        name: 'kazi_check_message',
        arguments: { text },
      });
      return JSON.parse(message.result.content[0].text) as { warnings: string[]; summary: string };
    };

    const scam = await check(
      'Data entry clerks needed in Nairobi. Pay a KSh 1,500 registration fee via M-Pesa to secure your slot today.',
    );
    expect(scam.warnings).toHaveLength(2);
    expect(scam.summary).toContain('Do not pay');

    const ordinary = await check('We are hiring a nurse in Kisumu. Apply on our careers page.');
    expect(ordinary.warnings).toEqual([]);
    expect(ordinary.summary).toContain('not proof');

    const jobs = await mcp(connector, 'tools/call', { name: 'kazi_list_jobs', arguments: {} });
    expect(jobs.message.result.content[0].text).not.toContain('Data entry');
  });

  it('refuses an unknown connector token', async () => {
    await start();
    const { status } = await mcp(`${base}/mcp/${'x'.repeat(43)}`, 'tools/list');
    expect(status).toBe(401);
  });

  it('refuses requests addressed to another host name', async () => {
    await start();
    // fetch() will not send a custom Host header, so use a raw request.
    const status = await new Promise<number | undefined>((resolve, reject) => {
      get(base, { headers: { host: 'attacker.example' } }, (response) => {
        response.resume();
        resolve(response.statusCode);
      }).on('error', reject);
    });
    expect(status).toBe(403);
  });

  it('issues hosted connectors only to signed-in accounts, one live address each', async () => {
    const accounts: AccountVerifier = {
      publishableKey: 'pk_test_x',
      frontendApi: 'example.clerk.accounts.dev',
      verify: async (token) =>
        token === 'good-session' ? { id: 'user_1', name: 'Amina' } : undefined,
    };
    await start(accounts);
    const issue = (token?: string) =>
      fetch(`${base}/connector`, {
        method: 'POST',
        headers: token ? { authorization: `Bearer ${token}` } : {},
      });

    expect((await issue()).status).toBe(401);
    expect((await issue('forged')).status).toBe(401);
    expect((await fetch(`${base}/join`, { method: 'POST' })).status).toBe(404);

    const connectorFor = async (token: string) => {
      const body = (await (await issue(token)).json()) as { data: { connectorUrl: string } };
      return atTestPort(body.data.connectorUrl);
    };
    const first = await connectorFor('good-session');
    const second = await connectorFor('good-session');
    expect((await mcp(first, 'tools/list')).status).toBe(401);
    expect((await mcp(second, 'tools/list')).status).toBe(200);
  });
});
