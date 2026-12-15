import { canonicalJson } from "../action-hash";
import type { ProblemDetails } from "../schemas/common";
import { constantTimeEqual, sha256Hex } from "./crypto";
import { problemDetails } from "./problem";

/** Default retention for idempotency records (24 hours). */
export const DEFAULT_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export interface IdempotencyScope {
  deviceId: string;
  route: string;
  idempotencyKey: string;
}

export interface IdempotencyStoreOptions {
  /** Record retention window in ms (default: 24 hours). */
  ttlMs?: number;
  /** Maximum cached entries before oldest entries are evicted (default: 10_000). */
  maxEntries?: number;
  /** Clock function for deterministic testing (default: `Date.now`). */
  now?: () => number;
}

export type IdempotencyExecutionResult<T> =
  | { status: "executed"; value: T }
  | { status: "replayed"; value: T }
  | { status: "conflict"; problem: ProblemDetails };

interface StoredEntry {
  payloadHash: string;
  value: unknown;
  expiresAt: number;
}

interface InFlightEntry {
  payloadHash: string;
  promise: Promise<unknown>;
}

/**
 * Scoped idempotency store keyed by `(device_id, route, idempotency_key)`.
 *
 * - Retries with the same key and canonically equal payload return the original result
 *   (including coalescing concurrent in-flight retries).
 * - Reusing a key with a different payload returns `409 invalid_request`.
 */
export class IdempotencyStore {
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly completed = new Map<string, StoredEntry>();
  private readonly inFlight = new Map<string, InFlightEntry>();

  constructor(options: IdempotencyStoreOptions = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_IDEMPOTENCY_TTL_MS;
    this.maxEntries = options.maxEntries ?? 10_000;
    this.now = options.now ?? Date.now;
  }

  private compositeKey(scope: IdempotencyScope): string {
    return `${scope.deviceId}\0${scope.route}\0${scope.idempotencyKey}`;
  }

  private conflictProblem(scope: IdempotencyScope): ProblemDetails {
    return problemDetails(409, "invalid_request", {
      title: "Idempotency Key Conflict",
      detail: `Idempotency key "${scope.idempotencyKey}" was already used for "${scope.route}" with a different payload`,
    });
  }

  /** Remove expired entries. */
  prune(now = this.now()): number {
    let removed = 0;
    for (const [key, entry] of this.completed) {
      if (now >= entry.expiresAt) {
        this.completed.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  async execute<T>(
    scope: IdempotencyScope,
    payload: unknown,
    fn: () => Promise<T> | T,
  ): Promise<IdempotencyExecutionResult<T>> {
    const key = this.compositeKey(scope);
    const payloadHash = await sha256Hex(canonicalJson(payload));
    const currentNow = this.now();

    const existing = this.completed.get(key);
    if (existing !== undefined) {
      if (currentNow >= existing.expiresAt) {
        this.completed.delete(key);
      } else if (!constantTimeEqual(existing.payloadHash, payloadHash)) {
        return { status: "conflict", problem: this.conflictProblem(scope) };
      } else {
        return { status: "replayed", value: existing.value as T };
      }
    }

    const pending = this.inFlight.get(key);
    if (pending !== undefined) {
      if (!constantTimeEqual(pending.payloadHash, payloadHash)) {
        return { status: "conflict", problem: this.conflictProblem(scope) };
      }
      const value = (await pending.promise) as T;
      return { status: "replayed", value };
    }

    const runPromise = Promise.resolve().then(() => fn());
    this.inFlight.set(key, { payloadHash, promise: runPromise });

    try {
      const value = await runPromise;
      const storedAt = this.now();
      this.completed.set(key, {
        payloadHash,
        value,
        expiresAt: storedAt + this.ttlMs,
      });
      this.enforceCapacity(storedAt);
      return { status: "executed", value };
    } finally {
      this.inFlight.delete(key);
    }
  }

  private enforceCapacity(now: number): void {
    if (this.completed.size <= this.maxEntries) {
      return;
    }
    this.prune(now);
    while (this.completed.size > this.maxEntries) {
      const oldestKey = this.completed.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.completed.delete(oldestKey);
    }
  }
}
