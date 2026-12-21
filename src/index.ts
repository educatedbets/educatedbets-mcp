/**
 * EducatedBets MCP server (Phase 1). Env:
 *   PORT                 default 8090
 *   MAIN_APP_URL         default http://localhost:3000 (the api-server; in its own container, the app's internal URL)
 *   MCP_INTERNAL_SECRET  shared with the api-server (≥16 chars); without it every call is anonymous
 *   REDIS_URL            optional; rate limits, the 45 s no-key answer cache and the usage counter fall back to this process without it
 *   MCP_SITE_URL         default https://educatedbets.net (links in answers)
 *   MCP_TRUST_PROXY      default "1": client IP = last X-Forwarded-For entry (Traefik); "0" = socket address
 */
import { createCallLog } from "./log";
import { startHttp } from "./http";
import { memoryAnswerStore, redisAnswerStore, type AnswerStore } from "./answer-cache";
import { memoryCounter, redisCounter, type Counter } from "./rate-limit";
import { createUsage, memoryUsageStore, redisUsageStore, type UsageStore } from "./usage";

async function stores(): Promise<{ counter: Counter; answerStore: AnswerStore; usageStore: UsageStore }> {
  const url = process.env.REDIS_URL;
  if (!url) return { counter: memoryCounter(), answerStore: memoryAnswerStore(), usageStore: memoryUsageStore() };
  try {
    const { createClient } = await import("redis");
    const c = createClient({ url, socket: { connectTimeout: 3000, reconnectStrategy: (n: number) => Math.min(n * 500, 5000) } });
    c.on("error", () => undefined);
    await c.connect();
    return {
      counter: redisCounter({ incr: (k) => c.incr(k), expire: (k, s) => c.expire(k, s) }),
      answerStore: redisAnswerStore({ get: (k) => c.get(k), set: (k, v, o) => c.set(k, v, o) }),
      usageStore: redisUsageStore({ hIncrBy: (k, f, n) => c.hIncrBy(k, f, n), expire: (k, s) => c.expire(k, s), hGetAll: (k) => c.hGetAll(k) }),
    };
  } catch {
    return { counter: memoryCounter(), answerStore: memoryAnswerStore(), usageStore: memoryUsageStore() };
  }
}

const mainAppUrl = process.env.MAIN_APP_URL || "http://localhost:3000";
const internalSecret = process.env.MCP_INTERNAL_SECRET || "";
const port = Number(process.env.PORT || 8090);
const log = createCallLog({ mainAppUrl, internalSecret });

const { counter, answerStore, usageStore } = await stores();
const server = startHttp({
  mainAppUrl, internalSecret, counter, answerStore, log: (r) => log.push(r), usage: createUsage(usageStore),
  trustProxy: process.env.MCP_TRUST_PROXY !== "0",
}, port);
server.on("listening", () => console.log(JSON.stringify({ msg: "educatedbets mcp listening", port, mainAppUrl, keyAuth: internalSecret.length >= 16 })));
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { void log.flush().finally(() => process.exit(0)); });
