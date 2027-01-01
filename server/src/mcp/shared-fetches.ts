import type { FetchInit, FetchText } from '../providers/http.js';

interface Answer {
  askedAt: number;
  text: Promise<string>;
  /** Characters held: known once the answer arrives, and 0 until then or when it failed. */
  chars: number;
}

/**
 * Shares what sources send between everyone on the hosted server. Each person's scan asks every
 * source for its feed; within `freshForMs` of the first request, everyone else reads that same
 * answer, so a source is asked once per window however many people scan. A failure is shared the
 * same way, so a source that refused one scan is not asked again by the next.
 *
 * Only scans read through it: a page a person asks for is fetched for them alone. What is shared is
 * what a source would send anyone, since a request carries its address and no one's details, and
 * each person's jobs still go to their own database.
 */
export class SharedFetches {
  private readonly answers = new Map<string, Answer>();
  private heldChars = 0;

  constructor(
    private readonly fetchText: FetchText,
    private readonly limits: { freshForMs: number; maxChars: number },
    private readonly now: () => Date = () => new Date(),
  ) {}

  readonly fetch: FetchText = (url, init = {}) => {
    const key = requestKey(url, init);
    const held = this.answers.get(key);
    if (held && !this.isStale(held)) return held.text;
    if (held) this.forget(key, held);

    const answer: Answer = {
      askedAt: this.now().getTime(),
      text: this.fetchText(url, init),
      chars: 0,
    };
    this.answers.set(key, answer);
    answer.text.then(
      (text) => {
        // It may have been dropped to make room while it was on its way.
        if (this.answers.get(key) !== answer) return;
        answer.chars = text.length;
        this.heldChars += text.length;
        this.trim();
      },
      // The caller handles the failure; here it only stays shared until it is stale.
      () => undefined,
    );
    return answer.text;
  };

  private isStale(answer: Answer): boolean {
    return this.now().getTime() - answer.askedAt >= this.limits.freshForMs;
  }

  private forget(key: string, answer: Answer): void {
    this.answers.delete(key);
    this.heldChars -= answer.chars;
  }

  /** Drops stale answers, then the oldest, until what is held fits the size limit. */
  private trim(): void {
    for (const [key, answer] of this.answers) {
      if (this.isStale(answer)) this.forget(key, answer);
    }
    for (const [key, answer] of this.answers) {
      if (this.heldChars <= this.limits.maxChars) return;
      this.forget(key, answer);
    }
  }
}

/** Two requests share an answer only when the source would see them as the same request. */
function requestKey(url: string, init: FetchInit): string {
  return JSON.stringify([url, init.accept ?? null, init.postJson ?? null]);
}
