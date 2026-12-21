/**
 * The model's lean always comes with its posted odds and sportsbook, and is named only when our chance beats what the
 * odds need (12-21: Patriots @ Chiefs came back as a "model lean" at 16.6% against odds needing 17.2%, odds null).
 * An opened game with no written reasons gets the numbers behind it, never a dead end, and never spends an open.
 */
import { describe, it, expect } from "vitest";
import { ALL_TOOLS, runTool } from "../server";
import { G, NOW, WHO, mockApp, type MockApp } from "./fixtures";
import { bookForLean, leanSideOf } from "../tools/member";

const tool = (n: string) => ALL_TOOLS.find((x) => x.name === n)!;

/** The Pro mock app with game G opened, no published lean on it, no written reasons, and this model lean. */
function appWith(modelLean: Record<string, unknown> | null, gpRows: unknown[] = []): MockApp {
  const base = mockApp(WHO.pro);
  const get = base.get.bind(base);
  base.get = async (path, query) => {
    if (path !== "/api/cc/game-detail") return get(path, query);
    base.gets.push(path);
    return { status: 200, body: {
      qRows: [{ game_id: G, qh: "Boston Bruins", qa: "Toronto Maple Leafs", modelLean }],
      gpRows, reasonsByGame: {}, breakdown: { all: false, opened: [G], potdGameId: "x", freeGameId: "x", limit: 15, used: 1, remaining: 14 },
    } };
  };
  return base;
}
const run = (n: string, app: MockApp) => runTool(tool(n), { game_id: G }, { app, who: WHO.pro, now: NOW });
// The main app's modelLean: odds but no sportsbook (lib/model-lean.ts modelLeanOf sets book: null).
const ML = (text: string, modelPct: number, odds: number) => ({ text, market: "moneyline", strength: "slight", modelPct, needsPct: 0, odds, book: null, gapPp: 0 });

describe("game_lean: the model's lean", () => {
  it("comes with the posted odds, the sportsbook, the break-even chance and the gap", async () => {
    const a = await run("game_lean", appWith(ML("Boston Bruins", 62, -150)));
    // FanDuel posts the very -150 the model was set against.
    expect(a.model_lean).toEqual({ side: "Boston Bruins", market: "moneyline", line: null, our_chance_pct: 62, posted_odds: { odds: -150, sportsbook: "FanDuel" }, break_even_pct: 60, gap_pct_points: 2 });
    expect(a.summary).toContain("-150 at FanDuel, need 60.0% to break even");
  });
  it("below what its odds need: no lean, and no side named", async () => {
    const a = await run("game_lean", appWith(ML("Toronto Maple Leafs", 40, 130)));
    expect(a).toMatchObject({ model_lean: null, no_lean: true, official: false });
    expect(a.summary).toMatch(/no lean\. Our number agrees with the market/);
    expect(a.summary).not.toMatch(/Maple Leafs\./);
    expect(JSON.stringify(a)).not.toMatch(/"side"/);
  });
  it("with no sportsbook posting odds on that side: no lean, never odds without a sportsbook", async () => {
    const a = await run("game_lean", appWith(ML("Draw", 40, 300)));
    expect(a).toMatchObject({ model_lean: null, no_lean: true });
  });
  it("official lean carries the break-even chance and the gap", async () => {
    const a = await run("game_lean", appWith(null, [{ game_id: G, rb: "Boston Bruins", bt: "moneyline", prob: 0.62, o: -150, book: "fanduel" }]));
    expect(a.lean).toMatchObject({ our_chance_pct: 62, posted_odds: { odds: -150, sportsbook: "FanDuel" }, break_even_pct: 60, gap_pct_points: 2 });
  });
});

describe("pure helpers", () => {
  it("leanSideOf reads moneyline, spread and total texts", () => {
    expect(leanSideOf("Boston Bruins to win", "moneyline", "Boston Bruins", "Toronto")).toEqual({ side: "home", line: null });
    expect(leanSideOf("Toronto +1.5", "spread", "Boston Bruins", "Toronto")).toEqual({ side: "away", line: 1.5 });
    expect(leanSideOf("Under 36.5", "total", null, null)).toEqual({ side: "under", line: 36.5 });
    expect(leanSideOf("Someone else", "moneyline", "A", "B")).toBeNull();
  });
  it("bookForLean: the same line only; the matching odds first, else the best odds", () => {
    const books = [{ key: "draftkings", homeSpread: -1.5, homeSpreadOdds: 160 }, { key: "fanduel", homeSpread: -1.5, homeSpreadOdds: 150 }, { key: "betmgm", homeSpread: -1, homeSpreadOdds: 200 }];
    expect(bookForLean(books, "spread", { side: "home", line: -1.5 }, 150)).toEqual({ odds: 150, sportsbook: "FanDuel" });
    expect(bookForLean(books, "spread", { side: "home", line: -1.5 }, 999)).toEqual({ odds: 160, sportsbook: "DraftKings" });
    expect(bookForLean(books, "spread", { side: "home", line: -2.5 }, 150)).toBeNull();
  });
});

describe("breakdown on an opened game with no written reasons", () => {
  it("answers with the lean's numbers and the facts, never a dead end, and spends no open", async () => {
    const app = appWith(null, [{ game_id: G, rb: "Under 6.5", bt: "under", ln: 6.5, prob: 0.55, o: -110, book: "draftkings" }]);
    const a = await run("breakdown", app);
    expect(a).toMatchObject({ open: true, official: true, written_reasons: false, opens_left_today: 14 });
    expect((a.lean as any).break_even_pct).toBe(52.4);
    expect((a.lean as any).line).toBe("6.5"); // a total is never signed
    expect(a.summary).toMatch(/is open\. We have no written reasons/);
    expect(a.summary).toContain("Our lean is Under 6.5.");
    expect(a.summary).not.toMatch(/no breakdown is written/);
    expect(app.posts).toEqual([]);
  });
  it("a model lean below its odds: no side, still not a dead end", async () => {
    const app = appWith(ML("Toronto Maple Leafs", 40, 130));
    const a = await run("breakdown", app);
    expect(a).toMatchObject({ open: true, no_lean: true, model_lean: null });
    expect(a.summary).toMatch(/No lean\. Our number agrees with the market/);
    expect(app.posts).toEqual([]);
  });
});
