import { describe, expect, it } from 'vitest';
import { UpstreamError } from '../src/errors.js';
import { SharedFetches } from '../src/mcp/shared-fetches.js';
import type { FetchText } from '../src/providers/http.js';

const MINUTE = 60 * 1000;
const FEED = 'https://jobs.example.com/feed/';

/** A stand-in network that records every request it is sent. */
function network(answer: (url: string) => Promise<string> = (url) => Promise.resolve(`of ${url}`)) {
  const asked: string[] = [];
  const fetchText: FetchText = (url) => {
    asked.push(url);
    return answer(url);
  };
  return { asked, fetchText };
}

function sharedOver(fetchText: FetchText, clock: { now: Date }, maxChars = 1_000_000) {
  return new SharedFetches(fetchText, { freshForMs: 10 * MINUTE, maxChars }, () => clock.now);
}

const later = (clock: { now: Date }, minutes: number) => {
  clock.now = new Date(clock.now.getTime() + minutes * MINUTE);
};

describe('SharedFetches', () => {
  it('asks a source once while its answer is fresh, and again once it is stale', async () => {
    const { asked, fetchText } = network();
    const clock = { now: new Date('2027-01-01T20:00:00Z') };
    const fetches = sharedOver(fetchText, clock);

    expect(await fetches.fetch(FEED)).toBe(`of ${FEED}`);
    later(clock, 9);
    expect(await fetches.fetch(FEED)).toBe(`of ${FEED}`);
    expect(asked).toHaveLength(1);

    later(clock, 1);
    await fetches.fetch(FEED);
    expect(asked).toHaveLength(2);
  });

  it('shares an answer that is still on its way', async () => {
    let arrive: (text: string) => void = () => undefined;
    const { asked, fetchText } = network(
      () =>
        new Promise((resolve) => {
          arrive = resolve;
        }),
    );
    const fetches = sharedOver(fetchText, { now: new Date() });

    const first = fetches.fetch(FEED);
    const second = fetches.fetch(FEED);
    arrive('<rss/>');

    expect(await Promise.all([first, second])).toEqual(['<rss/>', '<rss/>']);
    expect(asked).toHaveLength(1);
  });

  it('shares a refusal until it is stale, so the next scan does not ask again', async () => {
    const { asked, fetchText } = network(() =>
      Promise.reject(new UpstreamError('jobs.example.com answered with HTTP 429.')),
    );
    const clock = { now: new Date('2027-01-01T20:00:00Z') };
    const fetches = sharedOver(fetchText, clock);

    await expect(fetches.fetch(FEED)).rejects.toThrow('HTTP 429');
    await expect(fetches.fetch(FEED)).rejects.toThrow('HTTP 429');
    expect(asked).toHaveLength(1);

    later(clock, 10);
    await expect(fetches.fetch(FEED)).rejects.toThrow('HTTP 429');
    expect(asked).toHaveLength(2);
  });

  it('keeps requests apart when the source would see them as different', async () => {
    const { asked, fetchText } = network();
    const fetches = sharedOver(fetchText, { now: new Date() });
    const search = 'https://acme.wd3.myworkdayjobs.com/wday/cxs/acme/careers/jobs';

    await fetches.fetch(search, { postJson: { offset: 0 } });
    await fetches.fetch(search, { postJson: { offset: 20 } });
    await fetches.fetch(search, { postJson: { offset: 0 } });
    await fetches.fetch(FEED, { accept: 'application/json' });
    await fetches.fetch(FEED, { accept: 'text/html' });

    expect(asked).toHaveLength(4);
  });

  it('lets the oldest answers go to stay within its size limit', async () => {
    const { asked, fetchText } = network(() => Promise.resolve('x'.repeat(40)));
    const fetches = sharedOver(fetchText, { now: new Date() }, 100);
    const feed = (name: string) => `https://${name}.example.com/feed/`;

    for (const name of ['a', 'b', 'c']) await fetches.fetch(feed(name));
    // 120 characters do not fit in 100, so the oldest answer, a's, was let go.
    await fetches.fetch(feed('c'));
    await fetches.fetch(feed('b'));
    await fetches.fetch(feed('a'));

    expect(asked).toEqual([feed('a'), feed('b'), feed('c'), feed('a')]);
  });
});
