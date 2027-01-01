import { AppError, UpstreamError } from '../errors.js';
import { assertPublicHttpUrl, type ResolveHost } from '../extract/safe-url.js';

export const PROJECT_URL = 'https://github.com/swiftkimani/kaziscout';
export const USER_AGENT = `KaziScout/0.2 (+${PROJECT_URL})`;

const DEFAULT_TIMEOUT_MS = 20_000;
// Feeds and job pages are small; anything larger is not something we want to parse.
const MAX_BODY_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const NETWORK_ATTEMPTS = 2;
const RETRY_DELAY_MS = 1_000;

export interface FetchInit {
  accept?: string;
  /** When set, the request is a POST carrying this value as JSON. Some job APIs are search endpoints. */
  postJson?: unknown;
}

export type FetchText = (url: string, init?: FetchInit) => Promise<string>;

interface Fetched {
  status: number;
  ok: boolean;
  text: string;
}

/**
 * Requests a URL, following redirects by hand: each new address has to pass the public-address
 * check, or a page on the open web could send the server into its own network. The first address
 * is the caller's to check.
 */
async function request(url: string, init: FetchInit, resolveHost?: ResolveHost): Promise<Response> {
  // One time limit for the redirects and the body together.
  const signal = AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
  let target = url;
  let postJson = init.postJson;
  for (let redirects = 0; ; redirects += 1) {
    const isPost = postJson !== undefined;
    const response = await fetch(target, {
      method: isPost ? 'POST' : 'GET',
      headers: {
        'user-agent': USER_AGENT,
        accept: init.accept ?? '*/*',
        ...(isPost ? { 'content-type': 'application/json' } : {}),
      },
      body: isPost ? JSON.stringify(postJson) : undefined,
      signal,
      redirect: 'manual',
    });
    const location = response.headers.get('location');
    if (!REDIRECT_STATUSES.has(response.status) || location === null) return response;
    await response.body?.cancel();
    if (redirects === MAX_REDIRECTS) {
      throw new UpstreamError(`${new URL(url).host} redirected too many times.`, { url });
    }
    target = (await assertPublicHttpUrl(new URL(location, target).href, resolveHost)).href;
    // As fetch itself does, 301, 302 and 303 turn a POST into a GET.
    if (response.status <= 303) postJson = undefined;
  }
}

/** Reads a body, stopping as soon as it passes the size limit, so a huge one is never held. */
async function readCapped(response: Response, url: string): Promise<string> {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of response.body ?? []) {
    bytes += chunk.byteLength;
    if (bytes > MAX_BODY_BYTES) {
      throw new UpstreamError(`${new URL(url).host} sent more data than expected.`, { url, bytes });
    }
    chunks.push(chunk);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

async function fetchOnce(
  url: string,
  init: FetchInit,
  resolveHost?: ResolveHost,
): Promise<Fetched> {
  const response = await request(url, init, resolveHost);
  if (!response.ok) {
    await response.body?.cancel();
    return { status: response.status, ok: false, text: '' };
  }
  // The time limit covers this too: a server can send headers and then stall.
  return { status: response.status, ok: true, text: await readCapped(response, url) };
}

/**
 * Makes a fetcher that reads a URL as text with a time limit, an identifying user agent, a size
 * cap and checked redirects. A network failure is retried once, because boards drop the odd
 * connection; an HTTP error or a refusal of our own is not. The POSTs made here are read-only
 * searches, so retrying them is as safe as retrying a GET.
 */
export function createFetchText(options: { resolveHost?: ResolveHost } = {}): FetchText {
  return async (url, init = {}) => {
    const host = new URL(url).host;
    let fetched: Fetched | undefined;
    let reason = '';
    for (let attempt = 1; attempt <= NETWORK_ATTEMPTS && !fetched; attempt += 1) {
      if (attempt > 1) await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      try {
        fetched = await fetchOnce(url, init, options.resolveHost);
      } catch (error) {
        // A refused redirect or an oversized page will not change on a second try.
        if (error instanceof AppError) throw error;
        reason = error instanceof Error ? error.message : String(error);
      }
    }
    if (!fetched) throw new UpstreamError(`Couldn't reach ${host}.`, { url, reason });
    if (!fetched.ok) {
      throw new UpstreamError(`${host} answered with HTTP ${fetched.status}.`, {
        url,
        status: fetched.status,
      });
    }
    return fetched.text;
  };
}

export const fetchText: FetchText = createFetchText();
