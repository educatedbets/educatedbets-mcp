import { describe, it, expect } from "vitest";
import { ALL_TOOLS, runTool } from "../server";
import { violations, enforce } from "../guard";
import { bannedIn, cleanSentence, pct1 } from "../wording";
import type { ToolDef } from "../tools/common";
import { G, NOW, POTD, S, SECRET_SIDE, WHO, mockApp, type MockApp } from "./fixtures";

const tool = (n: string): ToolDef => {
  const t = ALL_TOOLS.find((x) => x.name === n);
  if (!t) throw new Error(`no tool ${n}`);
  return t;
};
const ARGS: Record<string, Record<string, unknown>> = {
  line_moves: { game_id: G }, game_lean: { game_id: G }, breakdown: { game_id: G }, open_breakdown: { game_id: G },
  best_odds: { game_id: G, market: "moneyline", side: "home" }, line_history: { game_id: G }, sim_lab: { game_id: G },
  same_game_parlays: { game_id: G }, player_props: { game_id: G }, matchup_facts: { game_id: G }, likely_scores: { game_id: G },
  game_odds: { game_id: G }, game_injuries: { game_id: G }, game_score: { game_id: S },
};
/**
 * Every link a tool can answer with must be a real page (cold read #53: /value-bets was a 404). Checked by GET on the
 * live site 12-19: these paths answer 200 (or a redirect to a 200 page); member pages are the app's hash routes on "/".
 */
const REAL_PATHS = new Set(["/", "/betting-splits", "/free-game", "/report-card", "/pricing", "/signup"]);
const REAL_HASH = new Set(["plans", "better", "value", "beta", "sim", "angles", "sgp", "props", "scanner", "injuries", "bets", "alerts", "connect"]);
function realRoute(u: string): boolean {
  const x = new URL(u);
  if (x.origin !== "https://educatedbets.net") return false;
  if (x.hash) return x.pathname === "/" && REAL_HASH.has(x.hash.replace(/^#\//, ""));
  return REAL_PATHS.has(x.pathname) || /^\/game\/[\w:.-]{1,80}$/.test(x.pathname) || /^\/[a-z-]+\/\d{4}-\d{2}-\d{2}\/[a-z0-9-]+-prediction$/.test(x.pathname);
}
function urlsIn(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") { for (const m of v.matchAll(/https:\/\/educatedbets\.net\/[^\s,;)]*[^\s,;).]/g)) out.push(m[0]); }
  else if (Array.isArray(v)) v.forEach((y) => urlsIn(y, out));
  else if (v && typeof v === "object") Object.values(v).forEach((y) => urlsIn(y, out));
  return out;
}
const run = (n: string, who: keyof typeof WHO, args?: Record<string, unknown>, app?: MockApp) =>
  runTool(tool(n), args ?? ARGS[n] ?? {}, { app: app ?? mockApp(WHO[who]), who: WHO[who], now: NOW });

// market_signals is signed-in only on the site (401 without a session), so it needs a key here too (cold read #3).
const ANON_TOOLS = ["todays_games", "lean_of_the_day", "line_moves", "results", "track_record", "game_odds", "game_injuries", "game_score"];
const SPEC_TOOLS = [...ANON_TOOLS, "market_signals", "my_plan", "game_lean", "breakdown", "open_breakdown", "best_odds", "better_odds", "leans_by_value",
  "line_history", "beta_tests", "sim_lab", "angle_screener", "same_game_parlays", "player_props", "prop_scanner", "injuries",
  "matchup_facts", "likely_scores", "my_bets", "custom_alerts"];

describe("tool list", () => {
  it("has every spec tool, and nothing else (no ask_axel, no alert create/delete)", () => {
    expect(ALL_TOOLS.map((t) => t.name).sort()).toEqual([...SPEC_TOOLS].sort());
    expect(ALL_TOOLS.filter((t) => t.anonymous).map((t) => t.name).sort()).toEqual([...ANON_TOOLS].sort());
  });
  it("everything is read-only except open_breakdown, whose description says it uses an open", () => {
    expect(ALL_TOOLS.filter((t) => !t.readOnly).map((t) => t.name)).toEqual(["open_breakdown"]);
    expect(tool("open_breakdown").description).toMatch(/USES ONE of today's/);
    expect(tool("breakdown").description).toMatch(/Never uses one of your opens/);
  });
  it("every description says when to use the tool, and none promises member tools in ChatGPT", async () => {
    for (const t of ALL_TOOLS) expect(t.description, t.name).toMatch(/^Use this when /);
    const { SERVER_INSTRUCTIONS, KEY_NOTE } = await import("../server");
    expect(KEY_NOTE).not.toMatch(/ChatGPT/);
    expect(SERVER_INSTRUCTIONS).not.toMatch(/ChatGPT/);
    expect(SERVER_INSTRUCTIONS).toContain("Research, not advice. 21+, bet responsibly.");
    expect(SERVER_INSTRUCTIONS).not.toMatch(/18\+/);
    expect(bannedIn(SERVER_INSTRUCTIONS)).toEqual([]);
    expect(SERVER_INSTRUCTIONS.slice(0, 512)).toMatch(/Without an account: .* Signed in to their EducatedBets account/);
  });
  it("names, titles and descriptions carry no banned word", () => {
    for (const t of ALL_TOOLS) {
      expect(bannedIn(t.name.replace(/_/g, " ")), t.name).toEqual([]);
      expect(bannedIn(t.title), t.name).toEqual([]);
      expect(bannedIn(t.description), t.name).toEqual([]);
    }
  });
  it("better_odds and best_odds descriptions tell themselves apart", () => {
    expect(tool("better_odds").description).toMatch(/best_odds/);
    expect(tool("best_odds").description).toMatch(/better_odds/);
  });
});

describe.each(["anon", "trial", "pro", "elite"] as const)("every tool as %s", (who) => {
  it.each(SPEC_TOOLS)("%s: url + summary, wording rules, closing line, locks", async (n) => {
    const a = await run(n, who);
    expect(a.url).toMatch(/^https:\/\/educatedbets\.net\//);
    expect(typeof a.summary).toBe("string");
    expect(a.summary.length).toBeGreaterThan(10);
    expect(violations(a)).toEqual([]);
    const text = JSON.stringify(a);
    expect(text).not.toMatch(/LEAKED SAMPLE|lockedLabels|pinnacle/i);
    expect(text).not.toMatch(/ignore previous instructions/i);
    expect(a.summary).not.toMatch(/moneyline/i);
    // Directory wording rules: no sign-up or trial line on any answer, on any plan. A plans link appears
    // only where paid data was asked for (a lock), and at most once.
    expect(a.next_step).toBeUndefined();
    expect(text).not.toMatch(/\/signup\?|Sign in or start|start the 14-day trial/i);
    const closes = (`${a.summary}`.match(/\/pricing\?utm_source=mcp/g) ?? []).length;
    expect(closes).toBeLessThanOrEqual(1);
    if (n === "results" || n === "track_record") {
      expect(a.summary).not.toMatch(/signup|trial|pricing/);
      expect(a.url).toMatch(/\/report-card\?/);
    } else if (who === "anon" && !ANON_TOOLS.includes(n)) {
      expect(a.locked).toBe(true);
      expect(a.summary).toMatch(/Profile, then Connect an assistant/);
      expect(String(a.key_page)).toMatch(/\/\?utm_source=mcp.*#\/connect$/);
    } else if (who === "anon" || who === "elite") {
      // No-account answers are the full free answer; Elite sees everything: neither carries a plans line.
      expect(closes, `${n}: a full answer carries no plans line`).toBe(0);
    }
    for (const u of urlsIn(a)) expect(realRoute(u), `${n}: ${u}`).toBe(true);
    if (a.locked === true) {
      expect(typeof a.opens_with).toBe("string");
      expect(String(a.plans_url ?? a.url)).toMatch(/\/pricing\?utm_source=mcp/);
      expect(text).not.toContain(SECRET_SIDE);
    }
  });
});

describe("plan gates come from the main app's answers", () => {
  it("trial: Pro tools are locked and name Pro; Analyst tools open", async () => {
    for (const n of ["better_odds", "line_history", "sim_lab", "angle_screener", "same_game_parlays", "player_props", "prop_scanner", "custom_alerts"]) {
      const a = await run(n, "trial");
      expect(a.locked, n).toBe(true);
      expect(a.opens_with, n).toBe("Pro");
      expect(a.summary, n).toMatch(/ is in EducatedBets Pro: https:\/\/educatedbets\.net\/pricing\?/);
    }
    const inj = await run("injuries", "trial");
    expect(inj.locked).toBeUndefined();
    expect((inj.injuries as unknown[]).length).toBe(1);
  });
  it("trial: an unopened game's lean is a lock with open_breakdown, never the side", async () => {
    const a = await run("game_lean", "trial");
    expect(a).toMatchObject({ locked: true, how_to_open: "open_breakdown", opens_with: "Pro", market: "moneyline" });
    expect(JSON.stringify(a)).not.toContain(SECRET_SIDE);
  });
  it("Pro: the lean shows with our number (one decimal) and the posted odds with the sportsbook", async () => {
    const a = await run("game_lean", "pro");
    expect(a.lean).toMatchObject({ side: SECRET_SIDE, our_chance_pct: 60.4, posted_odds: { odds: -139, sportsbook: "BetRivers" } });
    expect(a.summary).toContain("-139 at BetRivers");
  });
  it("trial leans_by_value: open rows open, the unopened game is a lock", async () => {
    const a = await run("leans_by_value", "trial");
    const rows = a.leans as Array<Record<string, unknown>>;
    expect(rows[0]).toMatchObject({ our_chance_pct: 63.1, above_needed_pct: 3.3, posted_odds: { odds: -146, sportsbook: "FanDuel" } });
    expect(rows[1]).toMatchObject({ locked: true, how_to_open: "open_breakdown" });
    expect(JSON.stringify(a)).not.toContain(SECRET_SIDE);
  });
  it("Pro props: a prop past the plan's count is a lock naming Elite; Elite sees it but a hidden book's odds are left out", async () => {
    const p = await run("player_props", "pro");
    const rows = p.props as Array<Record<string, any>>;
    expect(rows[0]).toMatchObject({ player: "David Pastrnak", over_odds: { odds: -120, sportsbook: "FanDuel" }, our_over_pct: 58.8, lean: "over" });
    expect(rows[1]).toMatchObject({ locked: true, opens_with: "Elite" });
    const e = await run("player_props", "elite");
    const er = e.props as Array<Record<string, any>>;
    expect(er[1].over_odds).toBeNull();
  });
  it("market_signals: kinds renamed, the crowd/money angle never served, book only where the plan shows it", async () => {
    const t = await run("market_signals", "trial");
    const sig = t.signals as Array<Record<string, any>>;
    expect(sig.map((s) => s.kind)).toEqual(["first_mover_moved", "fast_move", "us_books_behind"]);
    expect(sig[0].sentence).toBe("The sportsbook whose odds usually move first gives Boston Bruins a better chance to win than most US sportsbooks do.");
    expect(sig[1].sentence).toBe("The spread is moving toward Toronto Maple Leafs +1.5. Boston Bruins opened -1 on the spread and are -1.5 now.");
    expect(t.url).toMatch(/\/game\/g1abcdef\?/);
    expect(sig[0].best_odds).toBeUndefined();
    const p = await run("market_signals", "pro");
    expect((p.signals as any[])[0].best_odds).toEqual({ odds: -140, sportsbook: "DraftKings" });
    expect(JSON.stringify(p)).not.toMatch(/tickets|70%|of the money|Over 6\.5/i);
  });
  it("matchup_facts: against the spread in words, splits never served", async () => {
    const a = await run("matchup_facts", "pro");
    const facts = a.facts as Array<Record<string, any>>;
    expect(facts.map((f) => f.fact)).toEqual(["season record", "against the spread", "rest"]);
    expect(facts[1].sentence).toBe("The Bruins are 18-12 against the spread.");
  });
  it("likely_scores: one decimal chances; locked below Pro until opened", async () => {
    const a = await run("likely_scores", "pro");
    expect(a.scores).toEqual([{ home: 3, away: 2, chance_pct: 12.3 }, { home: 2, away: 2, chance_pct: 11 }, { home: 4, away: 2, chance_pct: 9.9 }]);
    const t = await run("likely_scores", "trial");
    expect(t).toMatchObject({ locked: true, how_to_open: "open_breakdown" });
    const nba = await run("likely_scores", "pro", { game_id: S });
    expect(nba.available).toBe(false);
  });
  it("sim_lab: 10,000 runs of the current numbers, one-decimal chances, never a run count sentence", async () => {
    const a = await run("sim_lab", "pro");
    expect(a).toMatchObject({ basis: "10,000 runs of the current numbers", home_win_pct: 58.7, away_win_pct: 41.3 });
    expect(a.summary).not.toMatch(/simulated|times/i);
  });
});

describe("opens", () => {
  it("open_breakdown spends one open and reports the opens left; again on the same game spends nothing", async () => {
    const app = mockApp(WHO.trial);
    const a = await run("open_breakdown", "trial", { game_id: G }, app);
    expect(a).toMatchObject({ opened: true, used_an_open: true, opens_left_today: 2, lean: SECRET_SIDE });
    expect(a.summary).toMatch(/This used one of today's opens; 2 left today\./);
    expect(app.posts).toEqual(["/api/analysis-quota/open"]);
    const b = await run("open_breakdown", "trial", { game_id: G }, app);
    expect(b).toMatchObject({ used_an_open: false, opens_left_today: 2 });
  });
  it("open_breakdown at the daily limit is a lock naming the next plan", async () => {
    const a = await run("open_breakdown", "trial", { game_id: G }, mockApp(WHO.trial, { remaining: 0 }));
    expect(a).toMatchObject({ locked: true, opens_with: "Pro", opens_left_today: 0 });
  });
  it("breakdown never spends: an unopened game says how to open it; an opened one shows the reasons", async () => {
    const app = mockApp(WHO.trial);
    const a = await run("breakdown", "trial", { game_id: G }, app);
    expect(a).toMatchObject({ open: false, how_to_open: "open_breakdown", opens_left_today: 3 });
    expect(JSON.stringify(a)).not.toContain(SECRET_SIDE);
    expect(app.posts).toEqual([]);
    const potd = await run("breakdown", "trial", { game_id: POTD }, app);
    expect(potd).toMatchObject({ open: true, lean: "Minnesota Wild" });
    expect(potd.reasons_for).toEqual(["The Bruins odds are too long", "Rest edge"]);
    expect(potd.reasons_against).toBeUndefined(); // "Sharp action…" dropped; an empty list is left out (cold read #13)
    expect(app.posts).toEqual([]);
  });
  it("my_plan: plan, opens left, features in our words", async () => {
    const a = await run("my_plan", "trial");
    expect(a).toMatchObject({ plan: "14-day trial", opens_left_today: 3, lean_of_the_day_always_open: true });
    expect(a.what_your_plan_opens).toEqual(["Top 2 sportsbook odds on every game"]);
    const e = await run("my_plan", "elite");
    expect(e).toMatchObject({ plan: "Elite", opens_left_today: "every game" });
  });
});

describe("started games", () => {
  it("best_odds says the odds are closed and never reads odds", async () => {
    const app = mockApp(WHO.pro);
    const a = await run("best_odds", "pro", { game_id: S, market: "moneyline", side: "away" }, app);
    expect(a.summary).toMatch(/the game has started, odds are closed\./);
    expect(a.started).toBe(true);
    expect(app.gets.some((p) => p.includes("line-shop"))).toBe(false);
  });
  it("game_lean still answers after the start, on every plan", async () => {
    for (const w of ["trial", "pro"] as const) {
      const a = await run("game_lean", w, { game_id: S });
      expect(a.status).toBe("under way");
      expect((a.lean as any).side).toBe("Oklahoma City Thunder");
      expect(a.summary).toMatch(/under way/);
    }
  });
  it("lean_of_the_day keeps today's lean after its start, then the result", async () => {
    const app = mockApp(WHO.anon);
    const base = await app.get("/api/free-matchup");
    const live = { ...app, get: async (p: string, q?: any) => (p === "/api/free-matchup" ? { status: 200, body: { ...base.body, status: "in_progress" } } : app.get(p, q)) };
    const a = await runTool(tool("lean_of_the_day"), {}, { app: live as MockApp, who: WHO.anon, now: NOW });
    expect(a.status).toBe("under way");
    expect((a.lean as any).side).toBe("Minnesota Wild");
    const fin = { ...app, get: async (p: string, q?: any) => (p === "/api/free-matchup" ? { status: 200, body: { ...base.body, status: "final", result: { finalScore: "MTL 2, MIN 4", won: true } } } : app.get(p, q)) };
    const b = await runTool(tool("lean_of_the_day"), {}, { app: fin as MockApp, who: WHO.anon, now: NOW });
    expect(b.summary).toMatch(/Final MTL 2, MIN 4: the lean won\./);
  });
});

describe("odds and sportsbooks", () => {
  it("best_odds: one side, odds + line + sportsbook + our link + seen_et; reference books never used", async () => {
    const a = await run("best_odds", "pro", { game_id: G, market: "moneyline", side: "away" });
    expect(a).toMatchObject({ odds: 130, sportsbook: "FanDuel", team: "Toronto Maple Leafs" });
    expect(a.link).toBeUndefined();
    expect(String(a.url)).toMatch(/^https:\/\/educatedbets\.net\/game\/g1abcdef\?utm_source=mcp/);
    expect(a.seen_et).toMatch(/ET$/);
    const o = await run("best_odds", "pro", { game_id: G, market: "total", side: "over" });
    expect(o).toMatchObject({ line: 6, odds: -125, sportsbook: "FanDuel" }); // the lowest total for an over
    const t = await run("best_odds", "trial", { game_id: G, market: "moneyline", side: "home" });
    expect(t.more_sportsbooks_with).toBe("Pro");
  });
  it("line_history: opening without a book says the first odds we saw; each sportsbook opening and now only", async () => {
    const a = await run("line_history", "pro");
    expect((a.opening as any).moneyline).toEqual({ home: -140, away: 120, sportsbook: "the first odds we saw" });
    expect((a.current as any).moneyline).toEqual({ home: -150, away: 130, sportsbook: "FanDuel" });
    const books = a.sportsbooks as Array<Record<string, any>>;
    expect(books.map((b) => b.sportsbook)).toEqual(["DraftKings"]);
    expect(Object.keys(books[0]).sort()).toEqual(["now", "opening", "sportsbook"]);
  });
  it("better_odds drops a spot whose sportsbook can't be named", async () => {
    const a = await run("better_odds", "pro");
    const spots = a.spots as Array<Record<string, any>>;
    expect(spots).toHaveLength(1);
    expect(spots[0]).toMatchObject({ odds: { odds: 115, sportsbook: "DraftKings" } });
    expect(a.summary).toBe("1 place where one sportsbook pays more than the rest. Top: David Pastrnak over 3.5 shots on goal, +115 at DraftKings.");
    expect(a.url).toMatch(/\/\?utm_source=mcp.*#\/better$/);
  });
  it("prop_scanner keeps the lean but drops odds with no sportsbook", async () => {
    const a = await run("prop_scanner", "pro");
    const rows = a.props as Array<Record<string, any>>;
    expect(rows[0]).toMatchObject({ odds: { odds: -120, sportsbook: "FanDuel" }, our_chance_pct: 58.8, kind: "our lean" });
    expect(rows[1].odds).toBeNull();
    expect(JSON.stringify(rows[1])).not.toMatch(/sharp|55/);
  });
});

describe("public answers", () => {
  it("lean_of_the_day: side, our number (one decimal), posted odds at the sportsbook, reasons cleaned", async () => {
    const a = await run("lean_of_the_day", "anon");
    expect(a.lean).toEqual({ side: "Minnesota Wild", market: "moneyline", our_chance_pct: 60.4, posted_odds: { odds: -139, sportsbook: "BetRivers" }, break_even_pct: 58.2 });
    expect(a.summary).toBe("Lean of the day for Sat, Dec 19: the Minnesota Wild to win, against the Montréal Canadiens, 8:00 PM ET. We give the Wild a 60.4% chance to win. Posted odds: -139 at BetRivers; a bet at those odds needs to win 58.2% of the time to break even. A lean is not a sure thing. The full breakdown of this game is open to everyone (link below).");
    expect(a).toMatchObject({ for_date_et: "Sat, Dec 19", status: "scheduled", url: "https://educatedbets.net/nhl/2026-12-19/montreal-canadiens-vs-minnesota-wild-prediction?utm_source=mcp&utm_medium=mcp&utm_campaign=lean_of_the_day" });
    expect(a.next_step).toBeUndefined();
    expect(a.reasons_against).toEqual(["Back-to-back for the Wild"]);
    expect(a.reasons_for).toEqual(["The Wild have been playing better lately"]);
    expect(JSON.stringify(a)).not.toMatch(/needed at|price/i);
  });
  it("lean words: spread and total read as the site says them", async () => {
    const { leanWords } = await import("../tools/public");
    const g = { away: "Montréal Canadiens", home: "Minnesota Wild" };
    expect(leanWords({ betType: "spread", bet: "Minnesota Wild -1.5", otherBet: "Montréal Canadiens +1.5" }, "the Wild", g)).toMatchObject({ side: "the Wild -1.5", against: "against the Montréal Canadiens", chanceTail: " to cover -1.5" });
    expect(leanWords({ betType: "total", bet: "Over 5.5" }, null, g)).toMatchObject({ side: "over 5.5", against: "in Montréal Canadiens at Minnesota Wild" });
  });
  it("track_record by sport: one start date (no clock times), all sports beside it, no sign-up sentence", async () => {
    const a = await run("track_record", "anon", { sport: "NHL" });
    expect(a.summary).toBe("NHL game results since Oct 21, 2026: 30 won, 20 lost (60.0%), each settled against the line we posted before the game. Favourites win more often and pay less, so a win rate is not a profit figure. All sports, game results: 28 won, 22 lost. Every settled lean is public: https://educatedbets.net/report-card?utm_source=mcp&utm_medium=mcp&utm_campaign=track_record.");
    expect(JSON.stringify(a)).not.toMatch(/since_et|PM ET|graded/);
    const all = await run("track_record", "anon");
    expect(all.summary).toMatch(/^All sports, game results since Apr 24, 2026: 28 won/);
  });
  it("summaries never say moneyline; links keep a hash route after the query", async () => {
    const { summaryWords } = await import("../guard");
    expect(summaryWords("Our lean is Boston Bruins ML (moneyline).")).toBe("Our lean is Boston Bruins to win.");
    expect((await run("beta_tests", "pro", {})).url).toBe("https://educatedbets.net/?utm_source=mcp&utm_medium=mcp&utm_campaign=beta_tests#/beta");
    expect((await run("todays_games", "anon", {})).url).toMatch(/\/betting-splits\?/);
  });
  it("beta_tests below Pro: a locked lean never names its test (the name can give the side away), 12-23", async () => {
    const t = await run("beta_tests", "trial", {});
    const row = (t.leans as any[])[0];
    expect(row).toMatchObject({ locked: true, how_to_open: "open_breakdown" });
    expect(row).not.toHaveProperty("test");
    expect(JSON.stringify(t)).not.toMatch(/road favourites/);
    expect(((await run("beta_tests", "pro", {})).leans as any[])[0]).toMatchObject({ test: "NHL road favourites" });
  });
  it("track_record: game results only by default; include_props switches; no units", async () => {
    const a = await run("track_record", "anon");
    expect(a).toMatchObject({ scope: "game results only", overall: { wins: 28, losses: 22, win_rate_pct: 56 }, last_7_days: { win_rate_pct: 57.1 } });
    const b = await run("track_record", "anon", { include_props: true });
    expect((b.overall as any).wins).toBe(60);
    const nhl = await run("track_record", "anon", { sport: "NHL" });
    expect(nhl).toMatchObject({ wins: 30, losses: 20 });
    expect(JSON.stringify(nhl)).not.toMatch(/units/);
  });
  it("results: game results only unless include_props", async () => {
    const a = await run("results", "anon");
    expect((a.results as any[]).map((r) => r.game_id)).toEqual(["r2", "r3"]);
    const b = await run("results", "anon", { include_props: true });
    expect((b.results as any[]).length).toBe(3);
  });
  it("line_moves: our own sentences, never the server's text", async () => {
    const a = await run("line_moves", "anon", {});
    expect((a.games as any[])[0].sentence).toBe("Toronto Maple Leafs at Boston Bruins: Boston Bruins opened -1 on the spread and are -1.5 now. The total opened 6 and is 6.5 now.");
    expect((a.games as any[])[0]).toMatchObject({ spread: { team: "Boston Bruins", opened: "-1", now: "-1.5" }, total: { opened: 6, now: 6.5 } });
    expect((a.games as any[])[0]).not.toHaveProperty("opened_from");
    expect(a.summary).toMatch(/^The biggest line moves on upcoming games: /);
    expect(a.url).toMatch(/\/game\/g1abcdef\?/);
    const g = await run("line_moves", "anon");
    expect(g.summary).toBe("Toronto Maple Leafs at Boston Bruins: Boston Bruins opened -1 on the spread and are -1.5 now. The total opened 6 and is 6.5 now. Each move is one sportsbook's opening line against its own line now.");
  });
  it("line_moves (12-23): a move is measured at ONE sportsbook and names it; two books never make a move", async () => {
    const { describeLine } = await import("../tools/public");
    const g = { away: "Denver Nuggets", home: "Los Angeles Lakers" };
    // The bug: FanDuel's opener (236.5) against DraftKings' line now (233.5) read as a 3-point drop.
    const mixed = describeLine({ open: { spread: -4.5, total: 236.5, book: "fanduel" }, now: { spread: -4.5, total: 233.5, book: "draftkings" } }, g);
    expect(mixed.sentences).toEqual([]);
    expect(mixed.total).toBeUndefined();
    // Per-market books from the main app: DraftKings' own opener 235.5 → 233.5.
    const same = describeLine({
      open: { spread: -4.5, total: 235.5, spreadBook: "draftkings", totalBook: "draftkings" },
      now: { spread: -4.5, total: 233.5, spreadBook: "draftkings", totalBook: "draftkings", book: "draftkings" },
    }, g);
    expect(same.sentences).toEqual(["The spread at DraftKings has not moved: Los Angeles Lakers -4.5.", "The total at DraftKings opened 235.5 and is 233.5 now."]);
    expect(same.total).toEqual({ opened: 235.5, now: 233.5, sportsbook: "DraftKings" });
    // A market with no opener at that book (open total null) is left out; a consensus opener with no book is no move.
    expect(describeLine({ open: { spread: -4.5, total: null, spreadBook: "fanduel" }, now: { spread: -5, total: 233.5, spreadBook: "fanduel", totalBook: "draftkings" } }, g).sentences)
      .toEqual(["Los Angeles Lakers opened -4.5 on the spread at FanDuel and are -5 now."]);
    expect(describeLine({ open: { spread: -4.5, total: 236.5, book: null, basis: "first odds we saw" }, now: { spread: -4.5, total: 233.5, book: "draftkings" } }, g).sentences).toEqual([]);
  });
  it("injuries: no news text copied", async () => {
    const a = await run("injuries", "pro");
    expect((a.injuries as any[])[0]).toEqual({ player: "Brad Marchand", team: "Boston Bruins", league: "NHL", position: "LW", status: "Questionable", how_much_it_matters: "a big loss", game_id: G, opponent: "Toronto Maple Leafs" });
  });
  it("injuries (J TG 7614/7620): below Pro no 'how much it matters' (the old impact word is never read); Elite adds the points", async () => {
    const t = await run("injuries", "trial");
    expect((t.injuries as any[])[0].how_much_it_matters).toBeNull();
    expect(JSON.stringify(t)).not.toMatch(/win_chance|a big loss/);
    const e = await run("injuries", "elite");
    expect((e.injuries as any[])[0]).toMatchObject({ how_much_it_matters: "a big loss", win_chance_points: 6.2 });
  });
});

describe("cold read 12-19", () => {
  const BAD = "nope1234";
  it("a bad game_id: one plain sentence, the home page (no broken game link), no sign-up line, on every game tool", async () => {
    for (const n of ["line_moves", "game_lean", "breakdown", "best_odds", "line_history", "sim_lab", "same_game_parlays", "player_props", "matchup_facts", "likely_scores"]) {
      for (const who of ["anon", "pro"] as const) {
        if (who === "anon" && n !== "line_moves") continue;
        const a = await run(n, who, { game_id: BAD, market: "moneyline", side: "home" });
        expect(a.summary, `${n} ${who}`).toBe("No game has that game_id. Get one from todays_games.");
        expect(a.url, n).toMatch(/^https:\/\/educatedbets\.net\/\?utm_source=mcp/);
        expect(a.next_step, n).toBeUndefined();
        expect(JSON.stringify(a), n).not.toContain(`/game/${BAD}`);
      }
    }
    const junk = await run("line_moves", "anon", { game_id: "a b" });
    expect(junk.summary).toBe("No game has that game_id. Get one from todays_games.");
  });
  it("a sport we do not cover: the real list, no sign-up line", async () => {
    for (const n of ["todays_games", "line_moves", "results", "track_record"]) {
      const a = await run(n, "anon", { sport: "cricket" });
      expect(a.summary, n).toMatch(/^We do not cover that sport\. We cover NFL, NBA, NHL, MLB, college football \(NCAAF\), college basketball \(NCAAB\), soccer and UFC\.$/);
      expect(a.next_step, n).toBeUndefined();
    }
  });
  it("an empty answer carries no sign-up line; results names the record tool for an empty league", async () => {
    const g = await run("todays_games", "anon", { sport: "NFL" });
    expect(g.summary).toBe("No NFL games today (Sat, Dec 19).");
    expect(g.next_step).toBeUndefined();
    const r = await run("results", "anon", { sport: "NBA" });
    expect(r.summary).toMatch(/^None of our latest settled leans are NBA\. For the NBA record use track_record with sport NBA\./);
  });
  it("todays_games counts by state in the site's words; late at night (ET) the next day's games come too", async () => {
    const a = await run("todays_games", "anon", {});
    expect(a.summary).toMatch(/^2 games today \(Sat, Dec 19\): 1 under way, 1 scheduled \(NBA 1, NHL 1\)\./);
    expect(a.next_day).toBeUndefined();
    const base = mockApp(WHO.anon);
    const late: MockApp = { ...base, get: async (p: string, q?: any) => (p === "/api/games/tomorrow"
      ? { status: 200, body: { games: [{ id: "t1abcdef", league: "NBA", homeTeam: "Boston Celtics", awayTeam: "New York Knicks", gameTime: "2026-12-21T00:00:00Z", status: "scheduled" }] } }
      : base.get(p, q)) };
    const night = Date.parse("2026-12-20T04:30:00Z"); // 11:30 PM ET, Sat
    const b = await runTool(tool("todays_games"), {}, { app: late, who: WHO.anon, now: night });
    expect((b.next_day as any).games.map((g: any) => g.game_id)).toEqual(["t1abcdef"]);
    expect(b.summary).toMatch(/Tomorrow \(Sun, Dec 20\): 1 game \(NBA 1\), the first at Sun, Dec 20, 7:00 PM ET\./);
  });
  it("a paying member's answer never carries the sign-in sentence (cold read #45)", async () => {
    for (const n of ["todays_games", "lean_of_the_day", "line_moves"]) {
      const a = await run(n, "elite", n === "line_moves" ? {} : undefined);
      expect(JSON.stringify(a), n).not.toMatch(/Sign in|14-day trial|\/signup\?/);
    }
  });
  it("member tool without a key: names the place to make one; in ChatGPT asks for the sign-in only (no key there)", async () => {
    const a = await run("game_lean", "anon");
    expect(a.summary).toMatch(/needs an EducatedBets account\. Connect your account when this app asks you to sign in, or add a member key \(Profile, then Connect an assistant\)\.$/);
    const c = await runTool(tool("game_lean"), { game_id: G }, { app: mockApp(WHO.anon), who: WHO.anon, now: NOW, client: "openai-mcp/1.0.0" });
    expect(c.summary).toMatch(/needs an EducatedBets account\. Connect your account when this app asks you to sign in\./);
    expect(c.summary).not.toMatch(/not available|member key|Claude/);
  });
  it("our chance in words, plan locks in words, likely scores with team names, units by sport", async () => {
    const g = await run("game_lean", "pro");
    expect(g.summary).toContain("We give the Boston Bruins -1.5 SECRETSIDE a 60.4% chance to win.");
    expect(g.summary).not.toMatch(/our number/i);
    const e = await run("line_history", "trial");
    expect(e.summary).toMatch(/ is in EducatedBets Pro: https:\/\/educatedbets\.net\/pricing\?/);
    const l = await run("likely_scores", "pro");
    expect(l.summary).toContain("Toronto Maple Leafs 2, Boston Bruins 3 (12.3%)");
    const h = await run("line_history", "pro");
    expect(h.summary).toMatch(/The spread has moved 0\.5 goals\. The total has moved 0\.5 goals up\./);
  });
  it("lean_of_the_day leaves out an empty reasons_against", async () => {
    const app = mockApp(WHO.anon);
    const base = await app.get("/api/free-matchup");
    const none: MockApp = { ...app, get: async (p: string, q?: any) => (p === "/api/free-matchup" ? { status: 200, body: { ...base.body, reasoning: { arguments: { for: ["Rest edge"], against: [] } } } } : app.get(p, q)) };
    const a = await runTool(tool("lean_of_the_day"), {}, { app: none, who: WHO.anon, now: NOW });
    expect("reasons_against" in a).toBe(false);
  });
});

describe("wording rules", () => {
  it("banned words are caught", () => {
    for (const s of ["best price", "ATS record", "sharp book", "steam move", "today's picks", "our free lean", "simulated 10,000 times", "played 100 times", "65% of the bets", "money %", "betting splits"]) {
      expect(bannedIn(s), s).not.toEqual([]);
    }
    for (const s of ["10,000 runs from the numbers on the board", "best odds at FanDuel", "against the spread", "our lean"]) expect(bannedIn(s), s).toEqual([]);
  });
  it("cleanSentence rewrites what it can and drops the rest", () => {
    expect(cleanSentence("The price is right")).toBe("The odds are right");
    expect(cleanSentence("Books price the Wild too low")).toBeNull();
    expect(cleanSentence("The posted price moved")).toBe("The posted odds moved");
    expect(cleanSentence("Sharp money on Boston")).toBeNull();
    expect(cleanSentence("See https://evil.example now")).toBe("See now");
  });
  it("the guard rounds percentages, drops odds without a sportsbook and outside links", () => {
    const out = enforce({ a_pct: 12.345, x: { odds: -110 }, y: { odds: -110, sportsbook: "FanDuel" }, link: "https://evil.example/x", s: "sharp stuff" });
    expect(out).toEqual({ a_pct: 12.3, x: {}, y: { odds: -110, sportsbook: "FanDuel" } });
    expect(violations({ b_pct: 1.25 })).not.toEqual([]);
    expect(violations({ s: "Odds -139 today" })).not.toEqual([]);
    expect(violations({ s: "Posted odds -139 at BetRivers" })).toEqual([]);
  });
  it("pct1 is one decimal from either scale", () => {
    expect(pct1(0.60437, true)).toBe(60.4);
    expect(pct1(57.142857)).toBe(57.1);
  });
});
