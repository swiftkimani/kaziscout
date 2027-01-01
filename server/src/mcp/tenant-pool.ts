import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import type { Board } from '../boards/registry.js';
import type { Config } from '../config.js';
import { migrate, openDb, type Db } from '../db/client.js';
import { fetchText as networkFetchText, type FetchText } from '../providers/http.js';
import type { BoardScan } from '../repositories/board-scans.js';
import { SharedFetches } from './shared-fetches.js';
import { ACCOUNT_ID } from './user-directory.js';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Calls one of KaziScout's own /v1 routes in-process and returns its JSON body. */
export type ApiCall = <T>(method: HttpMethod, url: string, payload?: object) => Promise<T>;

/** A failed /v1 call, carrying the API's own human-readable message. */
export class ApiCallError extends Error {}

// A full scan makes one request to every source, so each person may start one every 10 minutes.
const SCAN_REST_MS = 10 * 60 * 1000;
// Sources' answers are shared for as long as a person rests between scans, so however many
// people scan, the server asks a source at most once in that time.
const SHARED_FOR_MS = SCAN_REST_MS;
// On 2027-01-01 one full scan's answers came to 24 million characters, about 25 MB of memory;
// this leaves a third more. Past it the oldest answers are dropped, which only means asking again.
const SHARED_MAX_CHARS = 32 * 1024 * 1024;

type LastScan =
  | { finishedAt: string; sources: number; failedSources: number; newJobs: number }
  | { finishedAt: string; error: string };

export type ScanStatus =
  | { status: 'queued'; queuedAt: string; placeInQueue: number; lastScan?: LastScan }
  | { status: 'started' | 'running'; startedAt: string; lastScan?: LastScan }
  | { status: 'resting'; lastScan: LastScan; nextScanAfter: string };

/**
 * Lets a fixed number of scans run at once across everyone on the server; the rest wait their
 * turn in arrival order. Each scan reads every source, so many at once would exhaust memory.
 */
export class ScanSlots {
  private busy = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(readonly limit: number) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError('The number of scan slots must be a whole number of at least 1');
    }
  }

  /**
   * Runs work as soon as a slot is free. `done` settles with the work's own result;
   * `placeInQueue` is how many scans are ahead of it, 0 once it is running.
   */
  run<T>(work: () => Promise<T>): { done: Promise<T>; placeInQueue: () => number } {
    let begin: () => void = () => {};
    const done = new Promise<T>((resolve, reject) => {
      begin = () => {
        this.busy += 1;
        void work()
          .then(resolve, reject)
          .finally(() => {
            this.busy -= 1;
            this.waiting.shift()?.();
          });
      };
    });
    if (this.busy < this.limit) begin();
    else this.waiting.push(begin);
    return {
      done,
      placeInQueue: () => {
        const index = this.waiting.indexOf(begin);
        return index === -1 ? 0 : index + 1;
      },
    };
  }
}

/**
 * Runs a person's scan in the background. A scan takes about a minute, longer than an AI client
 * waits for one tool call, so the tool starts it and later calls read how it went.
 */
export class ScanRunner {
  private queued?: { since: Date; placeInQueue: () => number };
  private runningSince?: Date;
  private last?: LastScan;

  constructor(
    private readonly call: ApiCall,
    private readonly now: () => Date,
    private readonly slots: ScanSlots,
  ) {}

  start(): ScanStatus {
    const now = this.now();
    const ahead = this.queued?.placeInQueue() ?? 0;
    if (this.queued && ahead > 0) {
      return {
        status: 'queued',
        queuedAt: this.queued.since.toISOString(),
        placeInQueue: ahead,
        lastScan: this.last,
      };
    }
    if (this.runningSince) {
      return { status: 'running', startedAt: this.runningSince.toISOString(), lastScan: this.last };
    }
    if (this.last) {
      const nextScanAfter = new Date(Date.parse(this.last.finishedAt) + SCAN_REST_MS);
      if (nextScanAfter > now) {
        return {
          status: 'resting',
          lastScan: this.last,
          nextScanAfter: nextScanAfter.toISOString(),
        };
      }
    }
    const { done, placeInQueue } = this.slots.run(() => {
      this.runningSince = this.now();
      return this.call<{ data: BoardScan[] }>('POST', '/v1/scans');
    });
    this.queued = { since: now, placeInQueue };
    void done
      .then(({ data }) => {
        this.last = {
          finishedAt: this.now().toISOString(),
          sources: data.length,
          failedSources: data.filter((scan) => scan.outcome === 'error').length,
          newJobs: data.reduce((total, scan) => total + scan.jobsNew, 0),
        };
      })
      .catch((error: unknown) => {
        this.last = {
          finishedAt: this.now().toISOString(),
          error: error instanceof Error ? error.message : 'The scan failed',
        };
      })
      .finally(() => {
        this.queued = undefined;
        this.runningSince = undefined;
      });
    const place = placeInQueue();
    return place > 0
      ? { status: 'queued', queuedAt: now.toISOString(), placeInQueue: place, lastScan: this.last }
      : { status: 'started', startedAt: now.toISOString(), lastScan: this.last };
  }
}

export interface Tenant {
  app: FastifyInstance;
  db: Db;
  call: ApiCall;
  scans: ScanRunner;
}

/**
 * One KaziScout app per person, each with its own SQLite file, built on first use and kept
 * open. Separate files mean one person's jobs, CV and tracker can never leak into another's.
 */
export class TenantPool {
  private readonly tenants = new Map<string, Promise<Tenant>>();
  private readonly scanSlots: ScanSlots;
  private readonly fetches: SharedFetches;

  constructor(
    private readonly options: {
      config: Config;
      boards: Board[];
      dataDir: string;
      /** How many people's scans may run at the same time. */
      scanSlots?: number;
      /** The network, for tests; production uses the real one. */
      fetchText?: FetchText;
      now?: () => Date;
    },
  ) {
    this.scanSlots = new ScanSlots(options.scanSlots ?? 2);
    this.fetches = new SharedFetches(
      options.fetchText ?? networkFetchText,
      { freshForMs: SHARED_FOR_MS, maxChars: SHARED_MAX_CHARS },
      options.now,
    );
  }

  get(userId: string): Promise<Tenant> {
    let tenant = this.tenants.get(userId);
    if (!tenant) {
      tenant = this.open(userId);
      this.tenants.set(userId, tenant);
      // A failed open must not be cached, or that person stays locked out until a restart.
      tenant.catch(() => this.tenants.delete(userId));
    }
    return tenant;
  }

  async closeAll(): Promise<void> {
    for (const pending of this.tenants.values()) {
      const tenant = await pending.catch(() => undefined);
      if (!tenant) continue;
      await tenant.app.close();
      tenant.db.close();
    }
    this.tenants.clear();
  }

  private async open(userId: string): Promise<Tenant> {
    // The id becomes a file name; refuse anything that could walk out of the data folder.
    if (!ACCOUNT_ID.test(userId)) throw new Error('Refusing an account id that is not path-safe');
    const db = openDb(join(this.options.dataDir, 'users', `${userId}.sqlite`));
    migrate(db);
    const app = await buildApp({
      config: this.options.config,
      db,
      boards: this.options.boards,
      // Only scans read the shared copy. A page a person asks for is fetched for them.
      fetchText: this.options.fetchText,
      sourceFetchText: this.fetches.fetch,
    });
    const call: ApiCall = async <T>(method: HttpMethod, url: string, payload?: object) => {
      const response = await app.inject({ method, url, payload });
      const body = (response.body ? response.json() : {}) as T & { error?: { message: string } };
      if (response.statusCode >= 400) {
        throw new ApiCallError(
          body.error?.message ?? `KaziScout answered HTTP ${response.statusCode}`,
        );
      }
      return body;
    };
    const scans = new ScanRunner(call, this.options.now ?? (() => new Date()), this.scanSlots);
    return { app, db, call, scans };
  }
}
