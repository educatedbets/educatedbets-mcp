import { describe, it, expect, afterAll } from "vitest";
import http from "node:http";
import { createHandler, type HttpDeps } from "../http";
import { memoryAnswerStore } from "../answer-cache";
import { memoryCounter } from "../rate-limit";
import type { MainApp } from "../main-app";
import { mockApp, WHO } from "./fixtures";

const GOOD = "ebk_" + "G".repeat(43);
const REVOKED = "ebk_" + "R".repeat(43);
const OAUTH_A = "ebo_" + "A".repeat(43); // member 201's OAuth sign-in
const OAUTH_B = "ebo_" + "B".repeat(43); // member 202's
const OAUTH_EXPIRED = "ebo_" + "E".repeat(43);
const LATER = "ebk_" + "L".repeat(43); // valid until the test revokes it
const revoked = new Set<string>();
const logged: Array<Record<string, unknown>> = [];
const seenKeys: Array<string | null> = [];
const gets: string[] = [];

function makeApp(key: string | null): MainApp {
  seenKeys.push(key);
  const base = mockApp(key ? WHO.pro : WHO.anon);
  return {
    async get(path, q) {
      gets.push(path);
      if (path === "/api/mcp/internal/whoami") {
        if ((key === GOOD || key === LATER) && !revoked.has(key)) return { status: 200, body: { keyId: key === GOOD ? 12 : 14, uid: 102, level: 2, trial: false } };
        if (key === OAUTH_A) return { status: 200, body: { keyId: null, uid: 201, level: 2, trial: false, via: "oauth" } };
        if (key === OAUTH_B) return { status: 200, body: { keyId: null, uid: 202, level: 0, trial: false, via: "oauth" } };
        return { status: 401, body: { error: "This MCP key was revoked or does not exist." } };
      }
      return base.get(path, q);
    },
    post: (p, b) => base.post(p, b),
  };
}

const servers: http.Server[] = [];
async function serve(extra: Partial<HttpDeps> = {}): Promise<string> {
  const h = createHandler({ mainAppUrl: "http://unused", internalSecret: "x".repeat(20), counter: memoryCounter(), log: (r) => logged.push({ ...r }), makeApp, trustProxy: false, ...extra });
  const server = http.createServer((req, res) => { void h(req, res); });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const a = server.address();
  return `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}/mcp`;
}
afterAll(() => Promise.all(servers.map((s) => new Promise<void>((r) => s.close(() => r())))));

const rpc = (url: string, body: unknown, key?: string) => fetch(url, {
  method: "POST",
  headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(key ? { authorization: `Bearer ${key}` } : {}) },
  body: JSON.stringify(body),
});
const call = (id: number, name = "todays_games", args: Record<string, unknown> = {}) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

describe("Streamable HTTP endpoint", () => {
  it("initialize + tools/list anonymously; annotations mark only open_breakdown as not read-only", async () => {
    const url = await serve();
    const init = await rpc(url, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
    expect(init.status).toBe(200);
    const list = await (await rpc(url, { jsonrpc: "2.0", id: 2, method: "tools/list" })).json() as any;
    const tools = list.result.tools as Array<{ name: string; description: string; annotations: { readOnlyHint: boolean } }>;
    expect(tools).toHaveLength(28);
    expect(tools.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name)).toEqual(["open_breakdown"]);
    expect(tools.find((t) => t.name === "market_signals")!.description).toMatch(/Needs the member's EducatedBets account: sign in when asked, or a member key\./);
    for (const t of tools) expect(t.description, t.name).toMatch(/Research, not advice\. 21\+, bet responsibly\.$/);
  });

  it("a key that isn't ours → 401; a revoked key → 401", async () => {
    const url = await serve();
    expect((await rpc(url, { jsonrpc: "2.0", id: 1, method: "tools/list" }, "sk-not-ours")).status).toBe(401);
    expect((await rpc(url, { jsonrpc: "2.0", id: 1, method: "tools/list" }, REVOKED)).status).toBe(401);
  });

  it("a key removed on the site gets the 401 on its very next tool call (no cached key check)", async () => {
    const url = await serve();
    const ok = await (await rpc(url, call(1, "my_plan"), LATER)).json() as any;
    expect(ok.result.structuredContent.plan).toBe("Pro");
    revoked.add(LATER);
    const r = await rpc(url, call(2, "my_plan"), LATER);
    expect(r.status).toBe(401);
    const b = await r.json() as any;
    expect(b.id).toBe(2);
    expect(b.error.message).toMatch(/This key was removed or does not exist\. Make a new one on educatedbets\.net: Profile, then Connect an assistant\./);
  });

  it("a valid key calls the main app with that key, and the call is logged", async () => {
    const url = await serve();
    logged.length = 0;
    const r = await (await rpc(url, call(3, "game_lean", { game_id: "g1abcdef" }), GOOD)).json() as any;
    expect(r.result.structuredContent.lean.our_chance_pct).toBe(60.4);
    expect(seenKeys).toContain(GOOD);
    await new Promise((res) => setTimeout(res, 10));
    expect(logged.at(-1)).toMatchObject({ tool: "game_lean", ok: true, keyId: 12, uid: 102, gameIds: "g1abcdef" });
    expect(typeof logged.at(-1)!.ipHash).toBe("string");
  });

  it("no-key limits: past the limit the tool call is answered with isError, its id echoed and the wait in words", async () => {
    const url = await serve({ anonLimits: { perIp: [{ win: 60, max: 3 }], all: [{ win: 60, max: 1000 }] } });
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) statuses.push((await rpc(url, call(i))).status);
    expect(statuses).toEqual([200, 200, 200]);
    const r = await rpc(url, call(77));
    expect(r.status).toBe(200);
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
    const b = await r.json() as any;
    expect(b.id).toBe(77);
    expect(b.result.isError).toBe(true);
    expect(b.result.content[0].text).toMatch(/^Too many calls in a short time\. Please wait \d+ seconds and try again\.$/);
    // in a batch the error carries the tool call's id
    const batch = await rpc(url, [{ jsonrpc: "2.0", method: "notifications/initialized" }, call(88)]);
    expect(batch.status).toBe(429);
    expect((await batch.json() as any).id).toBe(88);
  });

  it("no shared no-key ceiling: one busy caller cannot lock every other no-key user out", async () => {
    const url = await serve({ anonLimits: { perIp: [{ win: 60, max: 1000 }], all: [{ win: 60, max: 2 }] } });
    await rpc(url, call(1)); await rpc(url, call(2));
    const b = await (await rpc(url, call(3))).json() as any;
    expect(b.result.isError).not.toBe(true);
  });

  it("no-key answers are cached: the same tool and arguments ask the main app once; keyed calls are never cached", async () => {
    const url = await serve({ answerStore: memoryAnswerStore() });
    gets.length = 0;
    const a = await (await rpc(url, call(1, "todays_games", { sport: "nhl" }))).json() as any;
    const b = await (await rpc(url, call(2, "todays_games", { sport: " NHL " }))).json() as any;
    expect(b.result.structuredContent).toEqual(a.result.structuredContent);
    expect(gets.filter((p) => p === "/api/games/today")).toHaveLength(1);
    await rpc(url, call(3, "todays_games", { sport: "nhl" }), GOOD);
    expect(gets.filter((p) => p === "/api/games/today")).toHaveLength(2);
  });

  it("a batch with more than one tools/call → 400 (one rate-limit charge can't cover several calls)", async () => {
    const url = await serve();
    expect((await rpc(url, [call(1, "track_record"), call(2, "track_record")], GOOD)).status).toBe(400);
  });

  it("GET /mcp: a browser gets the public page (GET and HEAD); an MCP client asking for a stream gets 405", async () => {
    const url = await serve({ pageHtml: "<!doctype html><title>Connect EducatedBets</title>" });
    const page = await fetch(url, { headers: { accept: "text/html,application/xhtml+xml" } });
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toMatch(/^text\/html/);
    expect(page.headers.get("vary")).toBe("Accept");
    expect(page.headers.get("cache-control")).toBe("public, max-age=300");
    expect(page.headers.get("content-security-policy")).toMatch(/default-src 'none'; style-src 'sha256-/);
    expect(await page.text()).toContain("Connect EducatedBets");
    const head = await fetch(url, { method: "HEAD", headers: { accept: "text/html" } });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    expect((await fetch(url, { headers: { accept: "text/event-stream" } })).status).toBe(405);
    // Crawlers that send */* (or no Accept) get the page too; JSON-only callers still get 405.
    const any = await fetch(url, { headers: { accept: "*/*" } });
    expect(any.status).toBe(200);
    expect(any.headers.get("content-type")).toContain("text/html");
    expect((await fetch(url, { headers: { accept: "application/json" } })).status).toBe(405);
    expect((await fetch(url)).status).toBe(200);
  });

  it("the page shipped in the package loads, and its style/script still match the hashes in the security policy", async () => {
    const { createHash } = await import("node:crypto");
    const { loadPage, PAGE_CSP } = await import("../http");
    const html = loadPage()!;
    expect(html).toMatch(/<title>Connect EducatedBets/);
    for (const tag of ["style", "script"]) {
      const body = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(html)![1];
      expect(PAGE_CSP).toContain(`sha256-${createHash("sha256").update(body).digest("base64")}`);
    }
  });
});

describe("OAuth sign-in (lazy: only member tools ask for it)", () => {
  const META = "https://educatedbets.net/.well-known/oauth-protected-resource/mcp";
  it("a member tool with no credential → HTTP 401 with the resource-metadata challenge, before any tool runs", async () => {
    const url = await serve();
    const before = gets.length;
    const r = await rpc(url, call(41, "game_lean", { game_id: "g1abcdef" }));
    expect(r.status).toBe(401);
    const ch = r.headers.get("www-authenticate")!;
    expect(ch).toMatch(/^Bearer /);
    expect(ch).toContain(`resource_metadata="${META}"`);
    expect(ch).toContain('scope="mcp"');
    expect(gets.length).toBe(before); // the main app was not asked
    // a batch hiding a member tool behind a public one gets the challenge too
    const b = await rpc(url, [{ jsonrpc: "2.0", id: 1, method: "tools/list" }, call(42, "my_bets")]);
    expect(b.status).toBe(401);
  });
  it("initialize, tools/list and no-account tools work without signing in", async () => {
    const url = await serve();
    expect((await rpc(url, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "claude-ai", version: "1" } } })).status).toBe(200);
    expect((await rpc(url, { jsonrpc: "2.0", id: 2, method: "tools/list" })).status).toBe(200);
    const r = await rpc(url, call(43, "todays_games"));
    expect(r.status).toBe(200);
    expect(r.headers.get("www-authenticate")).toBeNull();
  });
  it("ChatGPT: a member tool with no sign-in → 200 error result carrying mcp/www_authenticate (starts ChatGPT's Connect)", async () => {
    const url = await serve();
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "user-agent": "openai-mcp/1.0.0" }, body: JSON.stringify(call(44, "game_lean", { game_id: "g1abcdef" })) });
    expect(r.status).toBe(200);
    const res = ((await r.json()) as any).result;
    expect(res.isError).toBe(true);
    expect(res.structuredContent.summary).toMatch(/needs an EducatedBets account\. Connect your account when this app asks you to sign in\./);
    const ch = res._meta["mcp/www_authenticate"];
    expect(ch).toHaveLength(1);
    expect(ch[0]).toMatch(/^Bearer /);
    expect(ch[0]).toContain('resource_metadata="https://educatedbets.net/.well-known/oauth-protected-resource/mcp"');
    expect(ch[0]).toMatch(/error="[a-z_]+"/);
    expect(ch[0]).toMatch(/error_description="[^"]+"/);
    // a no-account tool from ChatGPT: a normal result, no challenge
    const ok = ((await (await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "user-agent": "openai-mcp/1.0.0" }, body: JSON.stringify(call(45, "todays_games")) })).json()) as any).result;
    expect(ok.isError).toBeFalsy();
    expect(ok._meta?.["mcp/www_authenticate"]).toBeUndefined();
  });
  it("tools/list: securitySchemes per tool (no-account tools noauth + oauth2, member tools oauth2 only)", async () => {
    const url = await serve();
    const tools = ((await (await rpc(url, { jsonrpc: "2.0", id: 2, method: "tools/list" })).json()) as any).result.tools as Array<any>;
    const types = (n: string) => tools.find((t) => t.name === n)._meta.securitySchemes.map((s: any) => s.type);
    expect(types("todays_games")).toEqual(["noauth", "oauth2"]);
    expect(types("game_lean")).toEqual(["oauth2"]);
    for (const t of tools) {
      expect(t._meta.securitySchemes.find((s: any) => s.type === "oauth2").scopes, t.name).toEqual(["mcp"]);
      expect(t.annotations, t.name).toMatchObject({ destructiveHint: false, openWorldHint: false });
      expect(typeof t.annotations.readOnlyHint, t.name).toBe("boolean");
    }
  });
  it("an OAuth token signs in as its own member; two members' tokens never mix", async () => {
    const url = await serve();
    logged.length = 0;
    const a = await (await rpc(url, call(45, "my_plan"), OAUTH_A)).json() as any;
    expect(a.result.structuredContent.plan).toBe("Pro");
    expect(seenKeys).toContain(OAUTH_A);
    await new Promise((res) => setTimeout(res, 10));
    expect(logged.at(-1)).toMatchObject({ tool: "my_plan", keyId: null, uid: 201 });
    await (await rpc(url, call(46, "my_plan"), OAUTH_B)).json();
    await new Promise((res) => setTimeout(res, 10));
    expect(logged.at(-1)).toMatchObject({ tool: "my_plan", keyId: null, uid: 202 });
  });
  it("an expired or revoked OAuth token → 401 invalid_token with the challenge (the client refreshes)", async () => {
    const url = await serve();
    const r = await rpc(url, call(47, "my_plan"), OAUTH_EXPIRED);
    expect(r.status).toBe(401);
    expect(r.headers.get("www-authenticate")).toMatch(/error="invalid_token".*resource_metadata=/);
    expect(((await r.json()) as any).error.message).toMatch(/sign-in has expired or was ended/);
    const bad = await rpc(url, { jsonrpc: "2.0", id: 1, method: "tools/list" }, "ebo_short");
    expect(bad.status).toBe(401);
    expect(bad.headers.get("www-authenticate")).toContain("resource_metadata=");
  });
  it("OAuth members are rate-limited per member, not in one shared bucket", async () => {
    const { checkLimits, memoryCounter: mc } = await import("../rate-limit");
    const c = mc();
    const a = { anon: false, level: 2, trial: false, keyId: null, uid: 201 };
    const b = { anon: false, level: 2, trial: false, keyId: null, uid: 202 };
    for (let i = 0; i < 30; i++) expect(await checkLimits(c, a, null, 1000)).toBeNull();
    expect(await checkLimits(c, a, null, 1000)).not.toBeNull();
    expect(await checkLimits(c, b, null, 1000)).toBeNull();
  });
});
