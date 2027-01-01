import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UnsafeUrlError, UpstreamError } from '../src/errors.js';
import { createFetchText, fetchText } from '../src/providers/http.js';

const servers: Server[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const server of servers.splice(0)) server.close();
});

/** A real server on this machine, so redirects are followed as the network would follow them. */
async function serve(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** Answers with a redirect to `location`, as a page that has moved does. */
const movedTo = (location: string) => new Response(null, { status: 301, headers: { location } });

describe('fetchText', () => {
  it('returns the body of a successful response', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('<rss/>')));

    await expect(fetchText('https://board.example/feed')).resolves.toBe('<rss/>');
  });

  it('sends a JSON search request as a POST when asked to', async () => {
    let sent: RequestInit | undefined;
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
      sent = init;
      return Promise.resolve(new Response('{}'));
    });

    await fetchText('https://jobs.example/search', { postJson: { limit: 20 } });

    expect(sent?.method).toBe('POST');
    expect(sent?.body).toBe('{"limit":20}');
    expect(new Headers(sent?.headers).get('content-type')).toBe('application/json');
  });

  it('reports an HTTP error with the host and status', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('no', { status: 503 })));

    await expect(fetchText('https://board.example/feed')).rejects.toThrow(
      'board.example answered with HTTP 503.',
    );
  });

  it('retries once when the connection drops, then returns the body', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', () => {
      calls += 1;
      return calls === 1
        ? Promise.reject(new TypeError('fetch failed'))
        : Promise.resolve(new Response('<rss/>'));
    });

    await expect(fetchText('https://board.example/feed')).resolves.toBe('<rss/>');
    expect(calls).toBe(2);
  });

  it('does not retry an HTTP error', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', () => {
      calls += 1;
      return Promise.resolve(new Response('no', { status: 404 }));
    });

    await expect(fetchText('https://board.example/feed')).rejects.toThrow('HTTP 404');
    expect(calls).toBe(1);
  });

  it('reports a board that stalls while sending its body as unreachable, not as a crash', async () => {
    const stalled = new ReadableStream({
      start(controller) {
        controller.error(
          new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
        );
      },
    });
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(stalled)));

    const failure = await fetchText('https://board.example/feed').catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UpstreamError);
    expect((failure as UpstreamError).message).toBe("Couldn't reach board.example.");
  });

  it('does not follow a redirect into this machine or a private network', async () => {
    let internalHits = 0;
    const internal = await serve((_request, response) => {
      internalHits += 1;
      response.end('internal only');
    });
    const outside = await serve((_request, response) => {
      response.writeHead(302, { location: `${internal}/admin` }).end();
    });

    const failure = await fetchText(outside).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UnsafeUrlError);
    expect(internalHits).toBe(0);
  });

  it('follows a redirect to a public address', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', (url: string) => {
      asked.push(url);
      return Promise.resolve(asked.length === 1 ? movedTo('/new') : new Response('<rss/>'));
    });
    const read = createFetchText({ resolveHost: () => Promise.resolve(['93.184.216.34']) });

    await expect(read('https://board.example/feed')).resolves.toBe('<rss/>');
    expect(asked).toEqual(['https://board.example/feed', 'https://board.example/new']);
  });

  it('gives up after too many redirects', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', () => {
      calls += 1;
      return Promise.resolve(movedTo('/again'));
    });
    const read = createFetchText({ resolveHost: () => Promise.resolve(['93.184.216.34']) });

    await expect(read('https://board.example/feed')).rejects.toThrow('redirected too many times');
    expect(calls).toBe(6);
  });

  it('stops reading a page once it passes the size limit', async () => {
    const megabyte = new Uint8Array(1024 * 1024);
    let sent = 0;
    const endless = new ReadableStream({
      pull(controller) {
        sent += 1;
        // Ends eventually, so that reading all of it fails the test instead of hanging it.
        if (sent > 64) controller.close();
        else controller.enqueue(megabyte);
      },
    });
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(endless)));

    await expect(fetchText('https://board.example/feed')).rejects.toThrow(
      'board.example sent more data than expected.',
    );
    expect(sent).toBeLessThan(10);
  });
});
