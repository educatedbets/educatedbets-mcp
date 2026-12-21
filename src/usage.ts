/**
 * MCP usage counter (traffic route 2, 12-19): per UTC day, calls by tool × app × key/no key. No personal data: no
 * address, no key id, no arguments, only those three labels and a count. Redis hash `mcp:usage:v1:<YYYY-MM-DD>`
 * (field `<tool>|<app>|key|nokey`), kept 90 days; an in-process fallback when Redis is down.
 * Read through GET /internal/usage?days=7 (x-mcp-internal: the shared secret; not routed publicly).
 */
import { isClientSlug } from "./wording";

export const USAGE_TTL_SEC = 90 * 86_400;
export const usageKey = (day: string) => `mcp:usage:v1:${day}`;
export const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export interface UsageStore {
  incr(key: string, field: string, ttlSec: number): Promise<void>;
  read(key: string): Promise<Record<string, number>>;
}

export function memoryUsageStore(): UsageStore {
  const m = new Map<string, { f: Map<string, number>; exp: number }>();
  return {
    async incr(key, field, ttlSec) {
      const now = Date.now();
      let e = m.get(key);
      if (!e || e.exp <= now) { e = { f: new Map(), exp: now + ttlSec * 1000 }; m.set(key, e); }
      e.f.set(field, (e.f.get(field) ?? 0) + 1);
    },
    async read(key) {
      const e = m.get(key);
      if (!e || e.exp <= Date.now()) return {};
      return Object.fromEntries(e.f);
    },
  };
}

export function redisUsageStore(
  client: {
    hIncrBy(k: string, f: string, n: number): Promise<unknown>;
    expire(k: string, s: number): Promise<unknown>;
    hGetAll(k: string): Promise<Record<string, string>>;
  },
  fallback = memoryUsageStore(),
): UsageStore {
  return {
    async incr(key, field, ttlSec) {
      try { await client.hIncrBy(key, field, 1); await client.expire(key, ttlSec); } catch { await fallback.incr(key, field, ttlSec); }
    },
    async read(key) {
      let out: Record<string, number> = {};
      try {
        const h = await client.hGetAll(key);
        out = Object.fromEntries(Object.entries(h ?? {}).map(([k, v]) => [k, Number(v) || 0]));
      } catch { /* Redis down: only what this process counted */ }
      const local = await fallback.read(key);
      for (const [k, v] of Object.entries(local)) out[k] = (out[k] ?? 0) + v;
      return out;
    },
  };
}

const TOOL_RE = /^[a-z_]{2,40}$/;

export interface UsageRow { tool: string; app: string; key: "key" | "nokey"; calls: number }
export interface UsageReport {
  from: string; to: string; days: number; total: number;
  by_tool: Record<string, number>; by_app: Record<string, number>; by_key: Record<string, number>;
  by_day: Array<{ date: string; total: number; rows: UsageRow[] }>;
}

export function createUsage(store: UsageStore, now: () => number = Date.now) {
  return {
    /** Never throws and never delays an answer for long: a lost count is fine. */
    record(tool: string, app: string | null | undefined, keyed: boolean): Promise<void> {
      if (!TOOL_RE.test(tool)) return Promise.resolve();
      const a = isClientSlug(app) ? app : "other";
      return store.incr(usageKey(utcDay(now())), `${tool}|${a}|${keyed ? "key" : "nokey"}`, USAGE_TTL_SEC).catch(() => undefined);
    },
    async report(days: number): Promise<UsageReport> {
      const n = Math.max(1, Math.min(90, Math.floor(days) || 7));
      const t = now();
      const by_tool: Record<string, number> = {}, by_app: Record<string, number> = {}, by_key: Record<string, number> = {};
      const by_day: UsageReport["by_day"] = [];
      let total = 0;
      for (let i = n - 1; i >= 0; i--) {
        const date = utcDay(t - i * 86_400_000);
        const h = await store.read(usageKey(date));
        const rows: UsageRow[] = [];
        for (const [field, calls] of Object.entries(h)) {
          const [tool, app, key] = field.split("|");
          if (!tool || !app || (key !== "key" && key !== "nokey") || !calls) continue;
          rows.push({ tool, app, key, calls });
          by_tool[tool] = (by_tool[tool] ?? 0) + calls;
          by_app[app] = (by_app[app] ?? 0) + calls;
          by_key[key] = (by_key[key] ?? 0) + calls;
          total += calls;
        }
        rows.sort((a, b) => b.calls - a.calls || a.tool.localeCompare(b.tool));
        by_day.push({ date, total: rows.reduce((s, r) => s + r.calls, 0), rows });
      }
      const sortDesc = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1]));
      return { from: by_day[0].date, to: by_day[by_day.length - 1].date, days: n, total, by_tool: sortDesc(by_tool), by_app: sortDesc(by_app), by_key, by_day };
    },
  };
}
export type Usage = ReturnType<typeof createUsage>;
