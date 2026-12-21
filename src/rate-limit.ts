/**
 * Speed limits (not allowances: what a member can SEE is decided by the main app's gates and daily opens).
 * Fixed windows in Redis (keys under `mcp:rl:`), with an in-process fallback when Redis is down.
 *
 * Without a key (designer cold read 12-19): Claude and ChatGPT call connectors from their own cloud, so one address
 * stands for every person using that app. No-key answers are the same for everyone and are cached for 45 s
 * (answer-cache.ts), so the main app is asked at most about once per tool and arguments per 45 s whatever the
 * traffic, and the no-key limits can be generous:
 *  - per address: 300 a minute, 6,000 an hour;
 *  - (no shared ceiling across all no-key callers: one caller could use it up for everyone; the answer cache and the main app's own per-address limits protect the main app)
 * With a key (unchanged): 30 a minute, and a day cap that grows with the plan (Free/trial 200, Analyst 300, Pro 500,
 * Elite 2,000).
 */
import type { Who } from "./wording";

export interface Counter { incr(key: string, ttlSec: number): Promise<number> }
export interface Limit { win: number; max: number }
export interface AnonLimits { perIp: Limit[]; all: Limit[] }

export const ANON_LIMITS: AnonLimits = {
  perIp: [{ win: 60, max: 300 }, { win: 3600, max: 6000 }],
  all: [{ win: 60, max: 1200 }, { win: 3600, max: 40_000 }],
};
const DAY_BY_LEVEL: Record<number, number> = { 0: 200, 1: 300, 2: 500, 3: 2000 };
export const keyLimits = (who: Who): Limit[] => [
  { win: 60, max: 30 },
  { win: 86_400, max: who.trial ? 200 : DAY_BY_LEVEL[who.level] ?? 200 },
];

export function memoryCounter(): Counter {
  const m = new Map<string, { n: number; exp: number }>();
  return {
    async incr(key, ttlSec) {
      const now = Date.now();
      const e = m.get(key);
      if (!e || e.exp <= now) { m.set(key, { n: 1, exp: now + ttlSec * 1000 }); if (m.size > 50_000) m.clear(); return 1; }
      e.n += 1;
      return e.n;
    },
  };
}

export function redisCounter(client: { incr(k: string): Promise<number>; expire(k: string, s: number): Promise<unknown> }, fallback = memoryCounter()): Counter {
  return {
    async incr(key, ttlSec) {
      try {
        const n = await client.incr(key);
        if (n === 1) await client.expire(key, ttlSec);
        return n;
      } catch {
        return fallback.incr(key, ttlSec);
      }
    },
  };
}

async function over(c: Counter, id: string, limits: Limit[], nowSec: number): Promise<number | null> {
  for (const l of limits) {
    const bucket = Math.floor(nowSec / l.win);
    const n = await c.incr(`mcp:rl:${id}:${l.win}:${bucket}`, l.win + 5);
    if (n > l.max) return (bucket + 1) * l.win - nowSec;
  }
  return null;
}

/** Returns null when allowed, or the seconds to wait. */
export async function checkLimits(
  c: Counter, who: Who, ipHash: string | null, nowSec = Math.floor(Date.now() / 1000), anon: AnonLimits = ANON_LIMITS,
): Promise<number | null> {
  // A key has its own limits; an OAuth sign-in (no key id) is limited per member.
  if (!who.anon) return over(c, who.keyId != null ? `k:${who.keyId}` : `u:${who.uid ?? "unknown"}`, keyLimits(who), nowSec);
  // No global no-key ceiling: one caller (or a few addresses) could use it up and lock every assistant user out.
  // The 45 s answer cache already bounds what reaches the main app, and the main app limits by the caller's own
  // address (x-mcp-client-ip). `anon.all` is kept in the type for config compatibility but not enforced.
  return over(c, `ip:${ipHash ?? "unknown"}`, anon.perIp, nowSec);
}
