/**
 * Short cache for no-key answers (designer cold read 12-19). A no-key answer is the same for everyone, so each one
 * (tool name + normalised arguments) is kept 45 s: in Redis when it is there (keys under `mcp:ans:`), else in this
 * process. Calls that arrive while the same answer is being worked out wait for it instead of asking the main app
 * again. Member (keyed) answers are never cached.
 */
import { createHash } from "node:crypto";

export const ANON_ANSWER_TTL_SEC = 45;

export interface AnswerStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSec: number): Promise<void>;
}

export function memoryAnswerStore(maxEntries = 2000): AnswerStore {
  const m = new Map<string, { v: string; exp: number }>();
  return {
    async get(key) {
      const e = m.get(key);
      if (!e) return null;
      if (e.exp <= Date.now()) { m.delete(key); return null; }
      return e.v;
    },
    async set(key, value, ttlSec) {
      if (m.size >= maxEntries) m.clear();
      m.set(key, { v: value, exp: Date.now() + ttlSec * 1000 });
    },
  };
}

export function redisAnswerStore(
  client: { get(k: string): Promise<string | null>; set(k: string, v: string, o: { EX: number }): Promise<unknown> },
  fallback = memoryAnswerStore(),
): AnswerStore {
  return {
    async get(key) {
      try { return await client.get(key); } catch { return fallback.get(key); }
    },
    async set(key, value, ttlSec) {
      try { await client.set(key, value, { EX: ttlSec }); } catch { await fallback.set(key, value, ttlSec); }
    },
  };
}

/** Same arguments, same key: keys sorted, empty values dropped, text trimmed, the sport upper-cased. */
export function normaliseArgs(args: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(args ?? {}).sort()) {
    let v = (args as Record<string, unknown>)[k];
    if (typeof v === "string") { v = v.trim(); if (k === "sport") v = (v as string).toUpperCase(); }
    if (v === undefined || v === null || v === "") continue;
    out[k] = v;
  }
  return out;
}

export function answerKey(tool: string, args: Record<string, unknown> | undefined): string {
  const h = createHash("sha256").update(`${tool}|${JSON.stringify(normaliseArgs(args))}`).digest("hex").slice(0, 32);
  return `mcp:ans:v1:${tool}:${h}`;
}

export interface AnswerCache {
  /** The cached answer, or `compute()` (stored when `keep` says so). */
  through<T>(tool: string, args: Record<string, unknown> | undefined, compute: () => Promise<T>, keep: (v: T) => boolean): Promise<T>;
}

export function createAnswerCache(store: AnswerStore, ttlSec = ANON_ANSWER_TTL_SEC): AnswerCache {
  const inflight = new Map<string, Promise<unknown>>();
  return {
    async through(tool, args, compute, keep) {
      const key = answerKey(tool, args);
      const hit = await store.get(key).catch(() => null);
      if (hit) {
        try { return JSON.parse(hit); } catch { /* fall through and recompute */ }
      }
      const running = inflight.get(key);
      if (running) return running as Promise<never>;
      const p = (async () => {
        const v = await compute();
        if (keep(v)) await store.set(key, JSON.stringify(v), ttlSec).catch(() => undefined);
        return v;
      })();
      inflight.set(key, p);
      try { return await p; } finally { inflight.delete(key); }
    },
  };
}
