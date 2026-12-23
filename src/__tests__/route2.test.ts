/** Traffic route 2 (12-19): the picture line on game answers, links tagged by app, the usage counter, three no-key tools. */
import { describe, it, expect, afterAll } from "vitest";
import http from "node:http";
import { ALL_TOOLS, runTool } from "../server";
import { violations } from "../guard";
import { createHandler } from "../http";
import { memoryCounter } from "../rate-limit";
import { memoryAnswerStore } from "../answer-cache";
import { createUsage, memoryUsageStore } from "../usage";
import { clientSlug, tagLinks } from "../wording";
import { ROSTER_NOTE, injuryLists } from "../tools/public";
import { G, NOW, POTD, S, SECRET_SIDE, WHO, mockApp } from "./fixtures";

const tool = (n: string) => ALL_TOOLS.find((x) => x.name === n)!;
const run = (n: string, who: keyof typeof WHO, args: Record<string, unknown>) =>
  runTool(tool(n), args, { app: mockApp(WHO[who]), who: WHO[who], now: NOW });

describe("the picture line", () => {
  it("every answer about one game ends with the game page's picture line", async () => {
    const cases: Array<[string, Record<string, unknown>, keyof typeof WHO, string]> = [
      ["game_odds", { game_id: G }, "anon", G], ["game_injuries", { game_id: G }, "anon", G], ["game_score", { game_id: S }, "anon", S],
      ["line_moves", { game_id: G }, "anon", G], ["lean_of_the_day", {}, "anon", POTD], ["game_lean", { game_id: G }, "trial", G],
      ["best_odds", { game_id: G, market: "moneyline", side: "home" }, "pro", G],
    ];
    for (const [n, args, who, id] of cases) {
      const a = await run(n, who, args);
      const keys = Object.keys(a);
      expect(keys[keys.length - 1], n).toBe("game_picture");
      expect(a.game_picture, n).toBe(`See this game's picture: https://educatedbets.net/game/${id}?utm_source=mcp&utm_medium=mcp&utm_campaign=${n}`);
      expect(violations(a), n).toEqual([]);
    }
  });
  it("no picture line on lists, on a bad game_id, or on a no-key lock", async () => {
    expect((await run("todays_games", "anon", {})).game_picture).toBeUndefined();
    for (const n of ["game_odds", "game_injuries", "game_score", "line_moves"]) {
      const a = await run(n, "anon", { game_id: "nope1234" });
      expect(a.summary, n).toBe("No game has that game_id. Get one from todays_games.");
      expect(a.game_picture, n).toBeUndefined();
    }
    const locked = await run("game_lean", "anon", { game_id: G });
    expect(locked.locked).toBe(true);
    expect(locked.game_picture).toBeUndefined();
    expect(JSON.stringify(locked)).not.toContain(SECRET_SIDE);
  });
});

describe("links tagged by app", () => {
  it("clientSlug maps app names to short slugs", () => {
    expect(clientSlug("claude-ai")).toBe("claude");
    expect(clientSlug("claude-code")).toBe("claude");
    expect(clientSlug("Claude-User")).toBe("claude");
    expect(clientSlug("openai-mcp/1.0.0")).toBe("chatgpt");
    expect(clientSlug("cursor-vscode")).toBe("cursor");
    expect(clientSlug("Visual Studio Code")).toBe("vscode");
    expect(clientSlug("telegram-bot")).toBe("telegram");
    expect(clientSlug("node")).toBeNull();
    expect(clientSlug(undefined)).toBeNull();
  });
  it("tagLinks swaps the placeholder in every one of our links, and only ours", async () => {
    const a = await run("game_odds", "anon", { game_id: G });
    const t = tagLinks(a, "chatgpt");
    const text = JSON.stringify(t);
    expect(text).not.toContain("utm_source=mcp");
    expect(text.match(/utm_source=chatgpt&utm_medium=mcp&utm_campaign=game_odds/g)!.length).toBeGreaterThanOrEqual(3);
    expect(tagLinks({ u: "https://example.com/x?utm_source=mcp&utm_medium=mcp" }, "claude")).toEqual({ u: "https://example.com/x?utm_source=mcp&utm_medium=mcp" });
    expect(JSON.stringify(tagLinks(a, "evil&x=1"))).toContain("utm_source=other&utm_medium=mcp");
  });
});

describe("no-key tools from the game page", () => {
  it("game_odds: every number with its sportsbook; unnamed books left out; two sportsbooks without a key", async () => {
    const a = await run("game_odds", "anon", { game_id: G });
    const books = a.sportsbooks as Array<Record<string, unknown>>;
    expect(books.map((b) => b.sportsbook)).toEqual(["DraftKings", "FanDuel"]);
    expect(a.more_sportsbooks_with).toBe("Pro");
    expect(JSON.stringify(a)).not.toMatch(/pinnacle/i);
    for (const m of a.summary.matchAll(/[+-]\d{3,4}\b(.{0,4})/g)) expect(m[1]).toMatch(/^ at /);
    expect(a.summary).not.toMatch(/\bfree\b|price|moneyline/i);
    const p = await run("game_odds", "pro", { game_id: G });
    expect(p.more_sportsbooks_with).toBeUndefined();
    const started = await run("game_odds", "anon", { game_id: S });
    expect(started.summary).toMatch(/the game has started, so the odds are closed\.$/);
  });
  it("game_injuries: name, position, status and injury only; no news text, weights or source", async () => {
    const a = await run("game_injuries", "anon", { game_id: G });
    expect(a.home_injuries).toEqual([{ player: "Brad Marchand", position: "LW", status: "questionable", injury: "Lower body" }]);
    expect(a.away_injuries).toEqual([]);
    expect(JSON.stringify(a)).not.toMatch(/ESPN|ignore previous|SECRET PROMPT|winProb|impact|McAvoy/i);
    expect(a.summary).toBe(`Injuries for Toronto Maple Leafs at Boston Bruins (Sat, Dec 19, 6:00 PM ET). Toronto Maple Leafs: nobody listed. Boston Bruins: Brad Marchand (LW) questionable, lower body. ${ROSTER_NOTE}`);
    expect(a.roster_note).toBe(ROSTER_NOTE);
  });
  it("game_injuries (12-23): current rosters said once; each list stays with its own team; no '(?)' position", () => {
    // Peyton Watson with Cleveland and Ja Morant with Portland are real trades (ESPN rosters 12-23), not a mapping bug.
    expect(ROSTER_NOTE).toMatch(/team they play for now/);
    const g = { away: "Cleveland Cavaliers", home: "Washington Wizards" };
    const body = {
      away: { team: "Cleveland Cavaliers", players: [{ name: "Peyton Watson", position: "G", status: "Questionable", injuryType: "Back" }, { name: "Zack Austin", position: "?", status: "Out" }] },
      home: { team: "Washington Wizards", players: [{ name: "Tristan Vukcevic", position: "F", status: "Out", injuryType: "Hip" }] },
    };
    const ok = injuryLists(body, g);
    expect(ok.away.players.map((p) => p.player)).toEqual(["Peyton Watson", "Zack Austin"]);
    expect(ok.away.players[1]).toEqual({ player: "Zack Austin", status: "out" });
    expect(ok.home.players.map((p) => p.player)).toEqual(["Tristan Vukcevic"]);
    // A payload with home and away the other way round is put back with the team it names.
    // J TG 7614/7620: the effect level only when the app sent one (Pro+), the points only with it (Elite).
    const pro = injuryLists({ away: { team: "Cleveland Cavaliers", players: [{ name: "A B", position: "G", status: "Out", impactLevel: "Big" }] }, home: { team: "Washington Wizards", players: [{ name: "C D", position: "F", status: "Out", impactLevel: "Small", winChancePts: 0.8 }] } }, g);
    expect(pro.away.players[0]).toEqual({ player: "A B", position: "G", status: "out", effect_on_game: "big" });
    expect(pro.home.players[0]).toEqual({ player: "C D", position: "F", status: "out", effect_on_game: "small", win_chance_points: 0.8 });
    expect(ok.away.players[0]).not.toHaveProperty("effect_on_game");
    const swapped = injuryLists({ away: body.home, home: body.away }, g);
    expect(swapped.away.team).toBe("Cleveland Cavaliers");
    expect(swapped.away.players[0].player).toBe("Peyton Watson");
    expect(swapped.home.players[0].player).toBe("Tristan Vukcevic");
  });
  it("game_score: teams, state and score only, never the lean", async () => {
    const a = await run("game_score", "anon", { game_id: S });
    expect(a).toMatchObject({ status: "live", score: { away: 61, home: 50 } });
    expect(a.summary).toBe("Oklahoma City Thunder at Charlotte Hornets is under way: Oklahoma City Thunder 61, Charlotte Hornets 50.");
    expect(JSON.stringify(a)).not.toMatch(/SECRETSIDE|0\.61|keyFactors|DraftKings/);
    const b = await run("game_score", "anon", { game_id: G });
    expect(b.summary).toBe("Toronto Maple Leafs at Boston Bruins has not started: it starts Sat, Dec 19, 6:00 PM ET.");
  });
  it("descriptions never name a code editor or promise anything free", () => {
    for (const n of ["game_odds", "game_injuries", "game_score"]) {
      expect(tool(n).anonymous).toBe(true);
      expect(tool(n).description).not.toMatch(/cursor|free/i);
    }
  });
});

describe("usage counter", () => {
  it("counts by tool × app × key per UTC day, nothing else", async () => {
    let now = Date.parse("2026-12-18T23:59:00Z");
    const store = memoryUsageStore();
    const u = createUsage(store, () => now);
    await u.record("todays_games", "claude", false);
    await u.record("todays_games", "claude", false);
    await u.record("game_lean", "chatgpt", true);
    now = Date.parse("2026-12-19T00:01:00Z");
    await u.record("game_odds", "weird slug", false);
    await u.record("Bad Tool!", "claude", false);
    expect(await store.read("mcp:usage:v1:2026-12-18")).toEqual({ "todays_games|claude|nokey": 2, "game_lean|chatgpt|key": 1 });
    const r = await u.report(2);
    expect(r).toMatchObject({ from: "2026-12-18", to: "2026-12-19", days: 2, total: 4, by_tool: { todays_games: 2, game_lean: 1, game_odds: 1 }, by_app: { claude: 2, chatgpt: 1, other: 1 }, by_key: { nokey: 3, key: 1 } });
    expect(r.by_day[1].rows).toEqual([{ tool: "game_odds", app: "other", key: "nokey", calls: 1 }]);
  });
});

describe("over HTTP", () => {
  const SECRET = "s".repeat(24);
  const servers: http.Server[] = [];
  afterAll(() => Promise.all(servers.map((s) => new Promise<void>((r) => s.close(() => r())))));
  async function serve() {
    const usage = createUsage(memoryUsageStore());
    const h = createHandler({
      mainAppUrl: "http://unused", internalSecret: SECRET, counter: memoryCounter(), log: () => undefined, usage,
      makeApp: () => mockApp(WHO.anon), trustProxy: false, answerStore: memoryAnswerStore(), pageHtml: null,
    });
    const server = http.createServer((req, res) => { void h(req, res); });
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const a = server.address();
    return `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`;
  }
  const rpc = (url: string, body: unknown, ua = "node") => fetch(`${url}/mcp`, {
    method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "user-agent": ua }, body: JSON.stringify(body),
  });
  const call = (id: number, name: string, args: Record<string, unknown>) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

  it("the app named at initialize tags later calls' links; the cache never mixes apps; usage counts them", async () => {
    const base = await serve();
    await rpc(base, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-ai", version: "1" } } });
    const a = await (await rpc(base, call(2, "game_odds", { game_id: G }))).json() as any;
    const text = JSON.stringify(a.result.structuredContent);
    expect(text).toContain("utm_source=claude&utm_medium=mcp&utm_campaign=game_odds");
    expect(text).not.toContain("utm_source=mcp&");
    expect(a.result.structuredContent.game_picture).toMatch(/^See this game's picture: https:\/\/educatedbets\.net\/game\/g1abcdef\?utm_source=claude&/);
    // Same answer from the cache, another app (by user-agent): its own tag.
    const b = await (await rpc(base, call(3, "game_odds", { game_id: G }), "openai-mcp/1.0.0")).json() as any;
    expect(JSON.stringify(b.result.structuredContent)).toContain("utm_source=chatgpt&utm_medium=mcp&utm_campaign=game_odds");
    const c = await (await rpc(base, call(4, "todays_games", {}), "some-agent")).json() as any;
    expect(JSON.stringify(c.result.structuredContent)).toContain("utm_source=other&utm_medium=mcp&utm_campaign=todays_games");

    expect((await fetch(`${base}/internal/usage?days=7`)).status).toBe(404);
    expect((await fetch(`${base}/internal/usage?days=7`, { headers: { "x-mcp-internal": "wrong".repeat(5) } })).status).toBe(404);
    const r = await fetch(`${base}/internal/usage?days=7`, { headers: { "x-mcp-internal": SECRET } });
    expect(r.status).toBe(200);
    const u = await r.json() as any;
    expect(u.days).toBe(7);
    expect(u.total).toBe(3);
    expect(u.by_tool).toEqual({ game_odds: 2, todays_games: 1 });
    expect(u.by_app).toMatchObject({ claude: 1, chatgpt: 1, other: 1 });
    expect(JSON.stringify(u)).not.toMatch(/127\.0\.0\.1|g1abcdef/);
  });
});
