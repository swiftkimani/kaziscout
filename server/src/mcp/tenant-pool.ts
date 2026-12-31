import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import type { Board } from '../boards/registry.js';
import type { Config } from '../config.js';
import { migrate, openDb, type Db } from '../db/client.js';
import type { BoardScan } from '../repositories/board-scans.js';
import { ACCOUNT_ID } from './user-directory.js';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Calls one of KaziScout's own /v1 routes in-process and returns its JSON body. */
export type ApiCall = <T>(method: HttpMethod, url: string, payload?: object) => Promise<T>;

/** A failed /v1 call, carrying the API's own human-readable message. */
export class ApiCallError extends Error {}

// A full scan makes one request to every source, so each person may start one every 10 minutes.
const SCAN_REST_MS = 10 * 60 * 1000;

type LastScan =
  | { finishedAt: string; sources: number; failedSources: number; newJobs: number }
  | { finishedAt: string; error: string };

export type ScanStatus =
  | { status: 'started' | 'running'; startedAt: string; lastScan?: LastScan }
  | { status: 'resting'; lastScan: LastScan; nextScanAfter: string };

/**
 * Runs a person's scan in the background. A scan takes about a minute, longer than an AI client
 * waits for one tool call, so the tool starts it and later calls read how it went.
 */
export class ScanRunner {
  private runningSince?: Date;
  private last?: LastScan;

  constructor(
    private readonly call: ApiCall,
    private readonly now: () => Date,
  ) {}

  start(): ScanStatus {
    const now = this.now();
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
    this.runningSince = now;
    void this.call<{ data: BoardScan[] }>('POST', '/v1/scans')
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
        this.runningSince = undefined;
      });
    return { status: 'started', startedAt: now.toISOString(), lastScan: this.last };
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

  constructor(
    private readonly options: {
      config: Config;
      boards: Board[];
      dataDir: string;
      now?: () => Date;
    },
  ) {}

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
    const app = await buildApp({ config: this.options.config, db, boards: this.options.boards });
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
    const scans = new ScanRunner(call, this.options.now ?? (() => new Date()));
    return { app, db, call, scans };
  }
}
