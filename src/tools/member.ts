/**
 * Member tools (personal key). Every answer comes from the main app's own endpoint called AS the member, so the plan
 * gates, the daily opens and the started-game rules are the site's, unchanged. A locked row is reported as a lock
 * naming the plan; the side is never shown and the server's lock text is never copied.
 */
import { z } from "zod";
import {
  bookTitle, cleanList, cleanSentence, etText, gameUrl, hasStarted, lineText, memberPlanLabel, name, oddsAt, oddsWithBook,
  pageUrl, pct1, pctText, planName, plansUrl, type OddsOut,
} from "../wording";
import {
  type Answer, type GameInfo, type ToolCtx, type ToolDef, amountText, chanceSentence, findGame, gameIdArg, gateOf, isSoccer,
  leagueArg, matchup, noSuchGame, notAvailable, openLocked, planLocked, quiet, sameLeague, splitMatchup, unavailableNow,
} from "./common";
import { breakEvenPct } from "./public";

const SPORT = z.string().max(24).optional().describe('League code, e.g. "NBA", "NFL", "NHL", "NCAAB" or "soccer". Leave out for every sport.');
const GAME_ID = z.string().max(80).describe("The game_id from todays_games.");

const badGame = noSuchGame;
const isProp = (r: any): boolean => !!r?.pn || /^prop/i.test(String(r?.bt ?? ""));
const MARKET_NAME: Record<string, string> = { moneyline: "moneyline", spread: "spread", over: "total", under: "total", total: "total" };

/** The game page data (every game today + 96 h), narrowed to one game. */
async function detailFor(ctx: ToolCtx, id: string) {
  const res = await ctx.app.get("/api/cc/game-detail");
  const b = res.body ?? {};
  const q = (Array.isArray(b.qRows) ? b.qRows : []).find((r: any) => String(r?.game_id) === id) ?? null;
  const gp = (Array.isArray(b.gpRows) ? b.gpRows : []).filter((r: any) => String(r?.game_id) === id && !isProp(r));
  const reasons = b.reasonsByGame && typeof b.reasonsByGame === "object" ? b.reasonsByGame[id] ?? null : null;
  const bd = b.breakdown ?? {};
  const opened = bd.all === true || (Array.isArray(bd.opened) && bd.opened.includes(id)) || bd.potdGameId === id || bd.freeGameId === id;
  const remaining: number | null = typeof bd.remaining === "number" ? bd.remaining : null;
  return { res, q, gp, reasons, opened, all: bd.all === true, remaining, propRows: Array.isArray(b.propRows) ? b.propRows : null };
}

const opensLeftText = (all: boolean, remaining: number | null): string =>
  all ? "every game opens on your plan" : remaining == null ? "" : `${remaining} open${remaining === 1 ? "" : "s"} left today`;

async function gameOr(ctx: ToolCtx, id: string): Promise<Pick<GameInfo, "away" | "home" | "league" | "start_et" | "game_time" | "status"> & Partial<GameInfo>> {
  return (await findGame(ctx, id)) ?? { away: null, home: null, league: null, start_et: null, game_time: null, status: "scheduled" };
}

// ── my_plan ──────────────────────────────────────────────────────────────────
const myPlan: ToolDef = {
  name: "my_plan",
  title: "My plan",
  description: "Use this when the member asks which plan they are on, how many game breakdowns they can still open today, or what their plan opens.",
  input: {}, readOnly: true, anonymous: false,
  async run(_args, ctx) {
    const tool = "my_plan";
    const url = pageUrl("/#/plans", tool);
    const st = await ctx.app.get("/api/subscription/status");
    const gate = gateOf(st, tool, url, "Your plan", ctx.who);
    if (gate) return gate;
    const q = await ctx.app.get("/api/analysis-quota");
    const s = st.body ?? {};
    const quota = q.status === 200 ? q.body ?? {} : {};
    const unlimited = quota.limit === null && typeof quota.used === "number";
    const plan = s.trialActive === true && Number(s.level) === 1 ? "14-day trial" : name(s.name) ?? planName(s.level);
    const opens = unlimited ? "every game" : typeof quota.remaining === "number" ? quota.remaining : null;
    return {
      plan, trial_ends_et: s.trialActive === true ? etText(s.trialExpiresAt) : null,
      opens_left_today: opens, opened_today: typeof quota.used === "number" ? quota.used : null,
      daily_opens: unlimited ? "every game" : typeof quota.limit === "number" ? quota.limit : null,
      lean_of_the_day_always_open: true,
      what_your_plan_opens: cleanList(s.features, 14),
      plans_url: plansUrl(tool), url,
      summary: `You are on the ${plan}${s.trialActive === true && s.trialExpiresAt ? ` (ends ${etText(s.trialExpiresAt)})` : ""}. ${unlimited ? "Every game's breakdown opens on your plan." : opens != null ? `You can open ${opens} more game breakdown${opens === 1 ? "" : "s"} today; the Lean of the day is always open.` : ""}`.trim(),
    };
  },
};

/** An official (published) lean row: side, our chance, posted odds with the sportsbook, break-even chance and gap. */
function officialLean(r: any) {
  const our = r.prob != null ? pct1(r.prob, true) : null;
  const posted = oddsWithBook(r.o, r.book);
  const be = posted ? breakEvenPct(posted.odds) : null;
  return {
    side: cleanSentence(r.rb, 120), market: MARKET_NAME[String(r.bt)] ?? name(r.bt),
    // A total's line is a number of points, never signed ("36.5", not "+36.5").
    line: MARKET_NAME[String(r.bt)] === "total" ? (lineText(r.ln)?.replace(/^\+/, "") ?? null) : lineText(r.ln),
    our_chance_pct: our, posted_odds: posted, break_even_pct: be,
    gap_pct_points: our != null && be != null ? Math.round((our - be) * 10) / 10 : null,
    result: r.resolved === true ? (r.won === true ? "won" : r.won === false ? "lost" : "push or void") : null,
  };
}

// ── game_lean ────────────────────────────────────────────────────────────────
const gameLean: ToolDef = {
  name: "game_lean",
  title: "Game lean",
  description: "Use this when someone asks which side EducatedBets leans to on one game. Returns our lean: the side, the chance we give it where the member's plan shows it, the posted odds with the sportsbook, the chance those odds need to break even, and the gap. On a game with no published lean it names the model's lean only when our chance beats what the odds need; otherwise it says there is no lean and names no side. Still answers after the game starts. A lean is our read, never a sure thing.",
  input: { game_id: GAME_ID }, readOnly: true, anonymous: false,
  async run(args, ctx) {
    const tool = "game_lean";
    const id = gameIdArg(args.game_id);
    if (!id) return badGame(tool);
    const url = gameUrl(id, tool);
    const d = await detailFor(ctx, id);
    const gate = gateOf(d.res, tool, url, "This game's lean", ctx.who);
    if (gate) return gate;
    const found = await findGame(ctx, id);
    if (!found && !d.q && !d.gp.length) return noSuchGame(tool);
    const g = await gameOr(ctx, id);
    const started = g.game_time ? hasStarted(g.game_time, ctx.now) : g.status !== "scheduled";
    const head = { game_id: id, league: g.league, away: g.away ?? name(d.q?.qa), home: g.home ?? name(d.q?.qh), start_et: g.start_et, status: started ? (g.status === "final" ? "final" : "under way") : "scheduled" };
    const m = matchup({ away: head.away, home: head.home });
    if (d.gp.length) {
      const r = d.gp[0];
      if (r.locked === true) {
        if (r.unlock === "open") return openLocked(tool, url, `Our lean on ${m}`, { ...head, market: MARKET_NAME[String(r.leanMarket)] ?? null });
        return planLocked(tool, r.requiredLevel, url, `Our lean on ${m}`, head);
      }
      const lean = officialLean(r);
      let summary = `${m}: our lean is ${lean.side}.`;
      if (lean.our_chance_pct != null) summary += ` ${chanceSentence(lean.side, lean.market, lean.our_chance_pct)}`;
      if (lean.posted_odds) summary += ` Posted odds: ${oddsAt(lean.posted_odds)}; they need ${pctText(lean.break_even_pct)} to break even.`;
      if (lean.result) summary += ` Result: ${lean.result}.`;
      else if (started) summary += " The game is under way.";
      return { ...head, official: true, lean, more_leans_on_this_game: Math.max(0, d.gp.length - 1), url, summary };
    }
    const q = d.q;
    if (!q) return { ...head, lean: null, url, summary: `${m}: we did not publish a lean on this game.` };
    if (q.locked === true) {
      if (q.unlock === "open" || q.lockReason === "read") return openLocked(tool, url, `Our read on ${m}`, head);
      return planLocked(tool, q.requiredLevel, url, `Our lean on ${m}`, head);
    }
    const ml = q.modelLean && typeof q.modelLean === "object" ? q.modelLean : null;
    if (ml && !started) {
      const ans = await modelLeanWithOdds(ctx, id, ml, head);
      if ("lean" in ans) {
        return { ...head, official: false, model_lean: ans.lean, url, summary: `${m}: we did not publish a lean on this game. ${modelLeanSentence(ans.lean)}` };
      }
      return { ...head, official: false, model_lean: null, no_lean: true, url, summary: `${m}: no lean. ${ans.none}` };
    }
    return { ...head, lean: null, url, summary: `${m}: we did not publish a lean on this game.` };
  },
};

// ── the model's lean, always with its posted odds ────────────────────────────
/** A model's lean as the MCP answers it: never without its posted odds, sportsbook, break-even chance and gap. */
export interface ModelLeanOut {
  side: string; market: string | null; line: string | null; our_chance_pct: number;
  posted_odds: OddsOut; break_even_pct: number; gap_pct_points: number;
}
const NO_LEAN_AGREES = "Our number agrees with the market on this game, so we name no side.";
const NO_LEAN_NO_ODDS = "No sportsbook has odds we can set our number against right now, so we name no side.";

/** Pure: which side (and line) of the game the model lean's text names. Exported for tests. */
export function leanSideOf(text: string, market: string, home: string | null, away: string | null): { side: Side; line: number | null } | null {
  if (market === "moneyline") {
    if (text === "Draw") return { side: "draw", line: null };
    const t = text.replace(/ to win$/, "");
    return home && t === home ? { side: "home", line: null } : away && t === away ? { side: "away", line: null } : null;
  }
  if (market === "spread") {
    const mm = /^(.*) ([+-]?\d+(?:\.\d+)?)$/.exec(text);
    if (!mm) return null;
    const side: Side | null = home && mm[1] === home ? "home" : away && mm[1] === away ? "away" : null;
    return side ? { side, line: Number(mm[2]) } : null;
  }
  const mm = /^(Over|Under) (\d+(?:\.\d+)?)$/.exec(text);
  return mm ? { side: mm[1] === "Over" ? "over" : "under", line: Number(mm[2]) } : null;
}

/** Pure: the sportsbook for a model lean's odds. The book that posts the very odds the model was compared with comes
 *  first; otherwise the best odds for the same side at the same line. Exported for tests. */
export function bookForLean(books: any[], market: string, at: { side: Side; line: number | null }, want: number | null): OddsOut | null {
  const cands: OddsOut[] = [];
  for (const b of books) {
    let odds: unknown, line: unknown = null;
    if (market === "moneyline") odds = at.side === "home" ? b.homeMoneyline : at.side === "away" ? b.awayMoneyline : at.side === "draw" ? b.drawMoneyline : null;
    else if (market === "spread") { odds = at.side === "home" ? b.homeSpreadOdds : b.awaySpreadOdds; line = at.side === "home" ? b.homeSpread : b.awaySpread; }
    else { odds = at.side === "over" ? b.overOdds : b.underOdds; line = b.overUnder; }
    if (market !== "moneyline" && !(typeof line === "number" && at.line != null && Math.abs(line - at.line) < 1e-9)) continue;
    const o = oddsWithBook(odds, b.title ?? b.key);
    if (o) cands.push(o);
  }
  return cands.find((c) => c.odds === want) ?? cands.sort((x, y) => decimal(y.odds) - decimal(x.odds))[0] ?? null;
}

/**
 * The model's lean (a game with no published lean) with the posted odds and sportsbook it is set against, the chance
 * those odds need to break even and the gap. The main app's modelLean carries the odds but no sportsbook (book: null),
 * so the sportsbook comes from the game's odds board. A side is named only when our chance beats the break-even
 * chance; otherwise the answer is "no lean" and names no side.
 */
async function modelLeanWithOdds(ctx: ToolCtx, id: string, ml: any, head: { home: string | null; away: string | null }): Promise<{ lean: ModelLeanOut } | { none: string }> {
  const side = cleanSentence(ml.text, 120), market = MARKET_NAME[String(ml.market)] ?? null, ours = pct1(ml.modelPct);
  if (!side || !market || ours == null) return { none: NO_LEAN_AGREES };
  let posted = oddsWithBook(ml.odds, ml.book);
  const at = leanSideOf(String(ml.text), market, head.home, head.away);
  if (!posted && at) {
    const res = await ctx.app.get(`/api/games/${encodeURIComponent(id)}/line-shop`).catch(() => null);
    const books: any[] = res?.status === 200 && Array.isArray(res.body?.bookmakers) ? res.body.bookmakers : [];
    posted = bookForLean(books, market, at, typeof ml.odds === "number" ? ml.odds : null);
  }
  if (!posted) return { none: NO_LEAN_NO_ODDS };
  const be = breakEvenPct(posted.odds);
  const gap = Math.round((ours - be) * 10) / 10;
  if (!(gap > 0)) return { none: NO_LEAN_AGREES };
  return { lean: { side, market, line: at?.line != null && market === "spread" ? lineText(at.line) : at?.line != null ? String(at.line) : null, our_chance_pct: ours, posted_odds: posted, break_even_pct: be, gap_pct_points: gap } };
}

const modelLeanSentence = (l: ModelLeanOut): string =>
  `Our model's lean, which is not counted in the record, is ${l.side}. ${chanceSentence(l.side, l.market, l.our_chance_pct)} The posted odds, ${oddsAt(l.posted_odds)}, need ${pctText(l.break_even_pct)} to break even, so our number is ${l.gap_pct_points.toFixed(1)} points above what the odds need.`;

// ── breakdown / open_breakdown ───────────────────────────────────────────────
function breakdownAnswer(tool: string, id: string, m: string, reasons: any, head: Record<string, unknown>, extra: Record<string, unknown>, url: string): Answer {
  const forList = cleanList(reasons?.for, 8), against = cleanList(reasons?.against, 8);
  const lean = cleanSentence(reasons?.lean, 120);
  return {
    ...head, lean, reasons_for: forList, ...(against.length ? { reasons_against: against } : {}), ...extra, url,
    summary: `${m}${lean ? `: the lean is ${lean}` : ""}. ${forList.length ? `For: ${forList.slice(0, 3).join("; ")}.` : ""}${against.length ? ` Against: ${against.slice(0, 2).join("; ")}.` : ""}`.replace(/\s+/g, " ").trim(),
  };
}

/**
 * An opened game with no written reasons for and against. They come only from the model's own run (its factors);
 * nothing writes them when a game is opened, on the site either, so waiting would not help. Instead of a dead end the
 * answer gives what the opened game page shows: the lean with its odds, break-even chance and gap, and the plain facts.
 */
async function noReasonsAnswer(ctx: ToolCtx, id: string, m: string, d: Awaited<ReturnType<typeof detailFor>>, g: { game_time?: unknown; status?: unknown },
  head: Record<string, unknown> & { home: string | null; away: string | null }, extra: Record<string, unknown>, url: string): Promise<Answer> {
  const started = g.game_time ? hasStarted(g.game_time, ctx.now) : g.status !== "scheduled";
  const parts: string[] = [];
  let leanOut: Record<string, unknown> = { lean: null };
  const r = d.gp.find((x: any) => x?.locked !== true && x?.rb);
  const ml = d.q && d.q.locked !== true && d.q.modelLean && typeof d.q.modelLean === "object" ? d.q.modelLean : null;
  if (r) {
    const l = officialLean(r);
    leanOut = { official: true, lean: l };
    parts.push(`Our lean is ${l.side}.`);
    if (l.our_chance_pct != null) parts.push(chanceSentence(l.side, l.market, l.our_chance_pct));
    if (l.posted_odds) parts.push(`Posted odds: ${oddsAt(l.posted_odds)}; they need ${pctText(l.break_even_pct)} to break even.`);
  } else if (ml && !started) {
    const a = await modelLeanWithOdds(ctx, id, ml, head);
    if ("lean" in a) { leanOut = { official: false, model_lean: a.lean }; parts.push(`We did not publish a lean on this game. ${modelLeanSentence(a.lean)}`); }
    else { leanOut = { official: false, model_lean: null, no_lean: true }; parts.push(`No lean. ${a.none}`); }
  } else parts.push("We did not publish a lean on this game.");
  let facts: string[] = [];
  const fr = await ctx.app.get(`/api/games/${encodeURIComponent(id)}/facts`).catch(() => null);
  if (fr?.status === 200 && Array.isArray(fr.body?.facts)) {
    const per: Record<string, string[]> = { home: [], away: [], other: [] };
    for (const f of fr.body.facts) {
      const mm = /^(home|away)_(.+)$/.exec(String(f?.id ?? ""));
      const t = FACT_NAME[mm ? mm[2] : String(f?.id ?? "")] ? cleanSentence(f?.text, 200) : null;
      if (t) per[mm ? mm[1] : "other"].push(t);
    }
    // Both teams, side by side (the board lists one team's facts first).
    for (let i = 0; facts.length < 6 && i < 6; i++) for (const k of ["away", "home", "other"]) if (per[k][i] && facts.length < 6) facts.push(per[k][i]);
  }
  return {
    ...head, ...leanOut, written_reasons: false, reasons_for: [], ...(facts.length ? { facts } : {}), ...extra, url,
    summary: `${m} is open. We have no written reasons for and against on this game; here is what is behind it. ${parts.join(" ")}${facts.length ? ` ${facts.slice(0, 3).join(" ")}` : ""}`.replace(/\s+/g, " ").trim(),
  };
}

const breakdown: ToolDef = {
  name: "breakdown",
  title: "Breakdown",
  description: "Use this when someone wants the full breakdown of a game that is already open for the member today (or the Lean of the day): the lean and the reasons for and against. Never uses one of your opens; use open_breakdown to open a new game.",
  input: { game_id: GAME_ID }, readOnly: true, anonymous: false,
  async run(args, ctx) {
    const tool = "breakdown";
    const id = gameIdArg(args.game_id);
    if (!id) return badGame(tool);
    const url = gameUrl(id, tool);
    const d = await detailFor(ctx, id);
    const gate = gateOf(d.res, tool, url, "This game's breakdown", ctx.who);
    if (gate) return gate;
    if (!(await findGame(ctx, id)) && !d.q && !d.gp.length && !d.reasons) return noSuchGame(tool);
    const g = await gameOr(ctx, id);
    const head = { game_id: id, league: g.league, away: g.away ?? name(d.q?.qa), home: g.home ?? name(d.q?.qh), start_et: g.start_et };
    const m = matchup({ away: head.away, home: head.home });
    const left = opensLeftText(d.all, d.remaining);
    if (!d.opened) {
      if (d.remaining === 0) return planLocked(tool, ctx.who.level >= 2 ? 3 : 2, url, `More breakdowns today`, { ...head, opens_left_today: 0 });
      return {
        ...head, open: false, opens_left_today: d.remaining, how_to_open: "open_breakdown", url,
        summary: `${m} is not open for you yet. open_breakdown opens it and uses one of today's opens${left ? ` (${left})` : ""}.`,
      };
    }
    if (!d.reasons) return noReasonsAnswer(ctx, id, m, d, g, head, { open: true, ...(d.all ? {} : { opens_left_today: d.remaining }) }, url);
    return breakdownAnswer(tool, id, m, d.reasons, head, { open: true, ...(d.all ? {} : { opens_left_today: d.remaining }) }, url);
  },
};

const openBreakdown: ToolDef = {
  name: "open_breakdown",
  title: "Open a breakdown",
  description: "Use this when the member asks to open a game's full breakdown that is not open yet. This USES ONE of today's breakdown opens on plans with a daily limit (re-opening a game you already opened today, or the Lean of the day, is not counted); ask the member first. The answer gives the breakdown and how many opens are left.",
  input: { game_id: GAME_ID }, readOnly: false, anonymous: false,
  async run(args, ctx) {
    const tool = "open_breakdown";
    const id = gameIdArg(args.game_id);
    if (!id) return badGame(tool);
    const url = gameUrl(id, tool);
    const res = await ctx.app.post("/api/analysis-quota/open", { gameId: id });
    if (res.status === 403 && res.body?.quotaExceeded) {
      return planLocked(tool, res.body.requiredLevel ?? 2, url, "More breakdowns today", { game_id: id, opened: false, opens_left_today: 0 });
    }
    const gate = gateOf(res, tool, url, "Opening a breakdown", ctx.who);
    if (gate) return gate;
    const o = res.body ?? {};
    const unlimited = o.limit === null;
    const left = unlimited ? "every game" : typeof o.remaining === "number" ? o.remaining : null;
    const d = await detailFor(ctx, id);
    const g = await gameOr(ctx, id);
    const head = { game_id: id, league: g.league, away: g.away ?? name(d.q?.qa), home: g.home ?? name(d.q?.qh), start_et: g.start_et };
    const m = matchup({ away: head.away, home: head.home });
    const extra = { opened: true, used_an_open: o.spent === true, opens_left_today: left };
    const tail = ` ${o.spent === true ? "This used one of today's opens" : "This did not use an open"}${typeof left === "number" ? `; ${left} left today.` : "."}`;
    if (!d.reasons) {
      const a = await noReasonsAnswer(ctx, id, m, d, g, head, extra, url);
      return { ...a, summary: `${a.summary}${tail}` };
    }
    const a = breakdownAnswer(tool, id, m, d.reasons, head, extra, url);
    return { ...a, summary: `${a.summary}${tail}` };
  },
};

// ── best_odds ────────────────────────────────────────────────────────────────
type Side = "home" | "away" | "draw" | "over" | "under";
const decimal = (o: number) => (o > 0 ? 1 + o / 100 : 1 + 100 / Math.abs(o));
function pickBest(books: any[], market: string, side: Side): { odds: OddsOut; line: number | null; seen: unknown } | null {
  const cands: Array<{ odds: OddsOut; line: number | null; seen: unknown }> = [];
  for (const b of books) {
    let odds: unknown, line: number | null = null;
    if (market === "moneyline") odds = side === "home" ? b.homeMoneyline : side === "away" ? b.awayMoneyline : side === "draw" ? b.drawMoneyline : null;
    else if (market === "spread") { odds = side === "home" ? b.homeSpreadOdds : side === "away" ? b.awaySpreadOdds : null; line = side === "home" ? b.homeSpread : side === "away" ? b.awaySpread : null; }
    else { odds = side === "over" ? b.overOdds : side === "under" ? b.underOdds : null; line = side === "over" || side === "under" ? b.overUnder : null; }
    const o = oddsWithBook(odds, b.title ?? b.key);
    if (o && (market === "moneyline" || typeof line === "number")) cands.push({ odds: o, line: typeof line === "number" ? line : null, seen: b.lastUpdate });
  }
  if (!cands.length) return null;
  // spread: the most points for the side; total: the lowest total for over, highest for under; then the best odds.
  const lineScore = (l: number | null) => (l == null ? 0 : market === "spread" ? l : side === "over" ? -l : l);
  cands.sort((a, b) => lineScore(b.line) - lineScore(a.line) || decimal(b.odds.odds) - decimal(a.odds.odds));
  return cands[0];
}
const bestOdds: ToolDef = {
  name: "best_odds",
  title: "Best odds",
  description: "Use this when someone asks who has the best odds on one side of one game. Returns the best odds right now, with the line, the sportsbook and when we saw it. For today's list of places where one sportsbook pays clearly more than the rest, use better_odds.",
  input: {
    game_id: GAME_ID,
    market: z.enum(["moneyline", "spread", "total"]),
    side: z.enum(["home", "away", "draw", "over", "under"]).describe("home/away/draw for moneyline and spread; over/under for total."),
  },
  readOnly: true, anonymous: false,
  async run(args, ctx) {
    const tool = "best_odds";
    const id = gameIdArg(args.game_id);
    if (!id) return badGame(tool);
    const url = gameUrl(id, tool);
    const g = await gameOr(ctx, id);
    const head = { game_id: id, league: g.league, away: g.away, home: g.home, start_et: g.start_et, market: args.market, side: args.side };
    if ((g.game_time && hasStarted(g.game_time, ctx.now)) || g.status === "live" || g.status === "final") {
      return { ...head, started: true, url, summary: `${matchup(g)}: the game has started, odds are closed.` };
    }
    const res = await ctx.app.get(`/api/games/${encodeURIComponent(id)}/line-shop`);
    const gate = gateOf(res, tool, url, "Best odds", ctx.who);
    if (gate) return gate;
    const books: any[] = Array.isArray(res.body?.bookmakers) ? res.body.bookmakers : [];
    const best = pickBest(books, String(args.market), args.side as Side);
    const team = args.side === "home" ? g.home ?? name(res.body?.homeTeam) : args.side === "away" ? g.away ?? name(res.body?.awayTeam) : null;
    const sideText = team ?? String(args.side);
    if (!best) return { ...head, best: null, url, summary: `${matchup(g)}: no sportsbook has odds on ${args.market === "moneyline" ? `${sideText} to win` : args.market === "total" ? `the ${args.side}` : `${sideText} on the spread`} right now.` };
    const limited = res.body?.limited === true;
    return {
      ...head, team, odds: best.odds.odds, sportsbook: best.odds.sportsbook, line: best.line != null ? (args.market === "spread" ? lineText(best.line) : best.line) : null,
      seen_et: etText(best.seen), books_compared: books.length, ...(limited ? { more_sportsbooks_with: "Pro", plans_url: plansUrl(tool) } : {}),
      url,
      // Below Pro (J TG 7592, 12-23) the app sends DraftKings and FanDuel only: say whose odds they are, never "best".
      summary: limited
        ? `${matchup(g)}: ${res.body?.onlyOther ? `DraftKings and FanDuel have no odds on this yet, so this is ${best.odds.sportsbook}'s: ` : "at DraftKings and FanDuel, the sportsbooks on this plan, "}${args.market === "moneyline" ? `${sideText} to win` : args.market === "spread" ? `${sideText} ${best.line != null ? lineText(best.line) : ""}`.trim() : `the ${args.side}${best.line != null ? ` ${best.line}` : ""}`} is ${oddsAt(best.odds)}${best.seen ? ` (seen ${etText(best.seen)})` : ""}. Pro compares every sportsbook and shows the best odds.`
        : `${matchup(g)}: the best odds on ${args.market === "moneyline" ? `${sideText} to win` : args.market === "spread" ? `${sideText} ${best.line != null ? lineText(best.line) : ""}`.trim() : `the ${args.side}${best.line != null ? ` ${best.line}` : ""}`} are ${oddsAt(best.odds)}${best.seen ? ` (seen ${etText(best.seen)})` : ""}.${limited ? ` Compared across the ${books.length} sportsbooks your plan shows; Pro compares more.` : ""}`,
    };
  },
};

// ── better_odds ──────────────────────────────────────────────────────────────
const betterOdds: ToolDef = {
  name: "better_odds",
  title: "Better odds",
  description: "Use this when someone asks where one sportsbook pays clearly more than the rest today (mostly player props). Unlike best_odds (one game, one side), this scans every game.",
  input: { sport: SPORT }, readOnly: true, anonymous: false,
  async run(args, ctx) {
    const tool = "better_odds";
    const url = pageUrl("/#/better", tool);
    const league = leagueArg(args.sport);
    const res = await ctx.app.get("/api/value-finder", league ? { leagues: league } : {});
    const gate = gateOf(res, tool, url, "Better odds", ctx.who);
    if (gate) return gate;
    const spots: any[] = Array.isArray(res.body?.spots) ? res.body.spots : [];
    const list = spots.map((s) => ({ s, o: oddsWithBook(s.odds, s.book) })).filter((x) => x.o).slice(0, 15).map(({ s, o }) => ({
      game_id: String(s.gameId), league: name(s.league), game: matchup({ away: name(s.awayTeam), home: name(s.homeTeam) }), start_et: etText(s.gameTime),
      player: name(s.player), market: name(s.marketLabel), side: s.side === "under" ? "under" : "over", line: typeof s.line === "number" ? s.line : null,
      odds: o, seen_et: etText(s.quoteAt ?? s.fetchedAt), url: gameUrl(String(s.gameId), tool),
    }));
    if (!list.length) return quiet({ spots: list, url, summary: "No sportsbook pays clearly more than the rest right now." });
    return {
      spots: list, url,
      summary: `${list.length} place${list.length === 1 ? "" : "s"} where one sportsbook pays more than the rest. Top: ${list.slice(0, 3).map((x) => `${x.player ?? x.game} ${x.side} ${x.line ?? ""} ${(x.market ?? "").toLowerCase()}, ${oddsAt(x.odds)}`.replace(/\s+/g, " ").replace(/ ,/g, ",")).join("; ")}.`,
    };
  },
};

// ── leans_by_value ───────────────────────────────────────────────────────────
const leansByValue: ToolDef = {
  name: "leans_by_value",
  title: "Leans by value",
  description: "Use this when someone asks which of today's leans look best on value. Returns today's game leans ordered by the gap between our chance and the chance the posted odds need to break even, biggest first. How many show their side and chance depends on the plan; the rest open with open_breakdown or a higher plan.",
  input: { sport: SPORT }, readOnly: true, anonymous: false,
  async run(args, ctx) {
    const tool = "leans_by_value";
    const url = pageUrl("/#/value", tool);
    const league = leagueArg(args.sport);
    const res = await ctx.app.get("/api/value-bets", league ? { league } : {});
    const gate = gateOf(res, tool, url, "Leans by value", ctx.who);
    if (gate) return gate;
    const rows: any[] = Array.isArray(res.body) ? res.body : [];
    const leans = rows.slice(0, 25).map((r) => {
      const t = splitMatchup(r.game);
      const base = { game_id: String(r.gameId), league: name(r.league), game: matchup(t), start_et: etText(r.gameTime), url: gameUrl(String(r.gameId), tool) };
      if (r.locked === true) return { ...base, locked: true, market: MARKET_NAME[String(r.leanMarket)] ?? null, how_to_open: "open_breakdown" };
      const p = typeof r.modelProbability === "number" ? r.modelProbability : null;
      return {
        ...base, lean: cleanSentence(r.description, 120), market: MARKET_NAME[String(r.betType)] ?? name(r.betType),
        our_chance_pct: p == null ? null : pct1(p <= 1 ? p * 100 : p), above_needed_pct: pct1(r.edge),
        posted_odds: oddsWithBook(r.postedOdds ?? r.bookOdds, r.book),
      };
    });
    const open = leans.filter((l: any) => !l.locked);
    const locked = leans.length - open.length;
    return {
      leans, url,
      summary: `${open.length} open lean${open.length === 1 ? "" : "s"}${locked ? `, ${locked} more open with open_breakdown or the Pro plan (${plansUrl(tool)})` : ""}.${open.length ? ` Top: ${open.slice(0, 3).map((l: any) => `${l.lean} (${l.game}${l.our_chance_pct != null ? `; we give it a ${pctText(l.our_chance_pct)} chance` : ""}${l.posted_odds ? `; posted odds ${oddsAt(l.posted_odds)}` : ""})`).join("; ")}.` : ""}`,
    };
  },
};

// ── line_history ─────────────────────────────────────────────────────────────
const lineHistory: ToolDef = {
  name: "line_history",
  title: "Line history",
  description: "Use this when someone asks where one game's line and odds opened and where they are now, overall and at each sportsbook (opening and now only, not the full series).",
  input: { game_id: GAME_ID }, readOnly: true, anonymous: false,
  async run(args, ctx) {
    const tool = "line_history";
    const id = gameIdArg(args.game_id);
    if (!id) return badGame(tool);
    const url = gameUrl(id, tool);
    const res = await ctx.app.get(`/api/games/${encodeURIComponent(id)}/line-history`);
    const gate = gateOf(res, tool, url, "Line history", ctx.who);
    if (gate) return gate;
    const g = await gameOr(ctx, id);
    const b = res.body ?? {};
    const point = (p: any, book: string | null) => p ? {
      spread: typeof p.spread === "number" ? lineText(p.spread) : null, total: typeof p.total === "number" ? p.total : null,
      ...(americanOddsPair(p.homeML, p.awayML) ? { moneyline: { home: americanOddsPair(p.homeML, p.awayML)![0], away: americanOddsPair(p.homeML, p.awayML)![1], sportsbook: book ?? "the first odds we saw" } } : {}),
      seen_et: etText(p.at),
    } : null;
    const openBook = bookTitle(b.open?.book);
    const nowBook = bookTitle(b.now?.book);
    const opening = point(b.open, openBook);
    const current = b.now ? point(b.now, nowBook) : null;
    if (current && (current as any).moneyline && !nowBook) delete (current as any).moneyline; // current odds need a sportsbook
    const series: any[] = Array.isArray(b.bookSeries) && b.bookSeries.length ? b.bookSeries : [];
    const perBook = (series.length ? series.map((s) => {
      const t = bookTitle(s.bookLabel ?? s.book);
      if (!t) return null;
      const side = (p: any) => ({
        spread: typeof p?.spread === "number" ? lineText(p.spread) : null, total: typeof p?.total === "number" ? p.total : null,
        ...(americanOddsPair(p?.homeML, p?.awayML) ? { moneyline: { home: americanOddsPair(p.homeML, p.awayML)![0], away: americanOddsPair(p.homeML, p.awayML)![1], sportsbook: t } } : {}),
        seen_et: etText(p?.at),
      });
      return { sportsbook: t, opening: side(s.open), now: side(s.now) };
    }) : (Array.isArray(b.books) ? b.books : []).map((s: any) => {
      const t = bookTitle(s.book);
      if (!t) return null;
      return {
        sportsbook: t,
        opening: { spread: typeof s.first?.spread === "number" ? lineText(s.first.spread) : null, total: s.first?.total ?? null, seen_et: etText(s.first?.at) },
        now: { spread: typeof s.latest?.spread === "number" ? lineText(s.latest.spread) : null, total: s.latest?.total ?? null, seen_et: etText(s.latest?.at) },
      };
    })).filter(Boolean).slice(0, 12);
    const m = matchup(g);
    const sm = typeof b.move?.spread === "number" ? b.move.spread : null, tm = typeof b.move?.total === "number" ? b.move.total : null;
    return {
      game_id: id, league: g.league, away: g.away, home: g.home, start_et: g.start_et, opening, current, sportsbooks: perBook, url,
      summary: `${m}: ${opening?.spread != null || opening?.total != null ? `opened at ${[opening?.spread != null ? `spread ${opening.spread}` : null, opening?.total != null ? `total ${opening.total}` : null].filter(Boolean).join(", ")}${openBook ? ` (${openBook})` : " (the first odds we saw)"}` : "no opening line recorded"}${current && (current.spread != null || current.total != null) ? `; now ${[current.spread != null ? `spread ${current.spread}` : null, current.total != null ? `total ${current.total}` : null].filter(Boolean).join(", ")}` : ""}.${sm ? ` The spread has moved ${amountText(sm, g.league, g.sport_key)}.` : ""}${tm ? ` The total has moved ${amountText(tm, g.league, g.sport_key)} ${tm > 0 ? "up" : "down"}.` : ""}`,
    };
  },
};
function americanOddsPair(h: unknown, a: unknown): [number, number] | null {
  const ok = (x: unknown) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) >= 100;
  return ok(h) && ok(a) ? [Math.round(h as number), Math.round(a as number)] : null;
}

// ── beta_tests ───────────────────────────────────────────────────────────────
const betaTests: ToolDef = {
  name: "beta_tests",
  title: "Beta tests",
  description: "Use this when someone asks about EducatedBets' Beta leans: leans from markets we are still testing, shown apart from our official leans and not counted in the record. Today's list, or one game's.",
  input: { game_id: GAME_ID.optional() }, readOnly: true, anonymous: false,
  async run(args, ctx) {
    const tool = "beta_tests";
    const id = gameIdArg(args.game_id);
    const url = id ? gameUrl(id, tool) : pageUrl("/#/beta", tool);
    const res = await ctx.app.get(id ? `/api/beta-bets/game/${encodeURIComponent(id)}` : "/api/beta-bets/today");
    const gate = gateOf(res, tool, url, "Beta tests", ctx.who);
    if (gate) return gate;
    if (res.body?.enabled === false) return notAvailable(tool, url, "Beta tests");
    const rows: any[] = Array.isArray(res.body?.leans) ? res.body.leans : [];
    const leans = rows.slice(0, 20).map((r) => {
      const t = splitMatchup(r.matchup);
      const base = { game_id: String(r.gameId), league: name(r.league), game: matchup(t), start_et: etText(r.gameTime), test: cleanSentence(r.laneTitle ?? r.lane?.title, 80), url: gameUrl(String(r.gameId), tool) };
      // A locked lean never names its test: a test's name can give the side away ("NBA road teams", "…(overs)").
      if (r.locked === true) { const { test: _t, ...rest } = base; return { ...rest, locked: true, how_to_open: r.unlock === "open" ? "open_breakdown" : null }; }
      return { ...base, lean: cleanSentence(r.pick, 120), market: name(r.marketLabel ?? r.market), odds: oddsWithBook(r.price, r.book), logged_et: etText(r.loggedAt) };
    });
    const open = leans.filter((l: any) => !l.locked);
    return {
      leans, beta: true, url,
      summary: `${open.length} Beta lean${open.length === 1 ? "" : "s"} (still being tested, not official)${leans.length > open.length ? `, ${leans.length - open.length} locked: open the game with open_breakdown or see the plans (${plansUrl(tool)})` : ""}.${open.length ? ` ${open.slice(0, 3).map((l: any) => `${l.lean} (${l.game}${l.odds ? `, ${oddsAt(l.odds)}` : ""})`).join("; ")}.` : ""}`,
    };
  },
};

// ── sim_lab ──────────────────────────────────────────────────────────────────
const simLab: ToolDef = {
  name: "sim_lab",
  title: "Sim lab",
  description: "Use this when someone asks how one game plays out from the current numbers. Returns, from 10,000 runs of the current numbers, each side's chance to win, the chance to cover the spread, the chance of the over, and the average score.",
  input: { game_id: GAME_ID }, readOnly: true, anonymous: false,
  async run(args, ctx) {
    const tool = "sim_lab";
    const id = gameIdArg(args.game_id);
    if (!id) return badGame(tool);
    const url = pageUrl("/#/sim", tool);
    const g = await findGame(ctx, id);
    if (!g) return noSuchGame(tool);
    if (!g.home || !g.away || !g.league) return { available: false, url, summary: "The Sim lab needs a game from today's or tomorrow's schedule." };
    const res = await ctx.app.post("/api/simulate/game", {
      homeTeam: g.home, awayTeam: g.away, league: g.league, gameTime: g.game_time ?? undefined,
      spread: g.spread ?? undefined, total: g.total ?? undefined, homeMoneyline: g.home_moneyline ?? undefined, awayMoneyline: g.away_moneyline ?? undefined,
      numSimulations: 10000,
    });
    if (res.status === 422) return notAvailable(tool, url, `The Sim lab for ${g.league}`);
    const gate = gateOf(res, tool, url, "The Sim lab", ctx.who);
    if (gate) return gate;
    const s = res.body ?? {};
    const pc = (v: unknown) => (typeof v === "number" ? pct1(v) : null);
    const out = {
      game_id: id, league: g.league, away: g.away, home: g.home, start_et: g.start_et,
      basis: "10,000 runs of the current numbers",
      home_win_pct: pc(s.moneyline?.homeWinPct), away_win_pct: pc(s.moneyline?.awayWinPct),
      ...(typeof s.moneyline?.pushPct === "number" && s.moneyline.pushPct > 0 && isSoccer(g.league, g.sport_key) ? { draw_pct: pc(s.moneyline.pushPct) } : {}),
      spread: typeof s.spread?.marketLine === "number" ? { home_line: lineText(s.spread.marketLine), home_cover_pct: pc(s.spread.homeCoverPct), away_cover_pct: pc(s.spread.awayCoverPct) } : null,
      total: typeof s.totals?.marketLine === "number" ? { line: s.totals.marketLine, over_pct: pc(s.totals.overPct), under_pct: pc(s.totals.underPct) } : null,
      average_score: { away: typeof s.avgAwayScore === "number" ? Math.round(s.avgAwayScore * 10) / 10 : null, home: typeof s.avgHomeScore === "number" ? Math.round(s.avgHomeScore * 10) / 10 : null },
      url,
    };
    return {
      ...out,
      summary: `${matchup(g)}, from 10,000 runs of the current numbers: ${g.home} win ${pctText(out.home_win_pct)}, ${g.away} win ${pctText(out.away_win_pct)}.${out.spread ? ` ${g.home} cover ${out.spread.home_line}: ${pctText(out.spread.home_cover_pct)}.` : ""}${out.total ? ` Over ${out.total.line}: ${pctText(out.total.over_pct)}.` : ""} Average score ${out.average_score.away}-${out.average_score.home}.`,
    };
  },
};

// ── angle_screener ───────────────────────────────────────────────────────────
const angleScreener: ToolDef = {
  name: "angle_screener",
  title: "Angle screener",
  description: "Use this when someone asks which situations fit today's games, such as a team on short rest or at the end of a long trip. Returns each situation (angle) with the games that fit it.",
  input: { sport: SPORT }, readOnly: true, anonymous: false,
  async run(args, ctx) {
    const tool = "angle_screener";
    const url = pageUrl("/#/angles", tool);
    const league = leagueArg(args.sport);
    const res = await ctx.app.get("/api/angle-screener");
    const gate = gateOf(res, tool, url, "The angle screener", ctx.who);
    if (gate) return gate;
    const angles = (Array.isArray(res.body?.angles) ? res.body.angles : []).map((a: any) => ({
      angle: cleanSentence(a.angle, 80), about: cleanSentence(a.description, 240),
      games: (Array.isArray(a.matchingGames) ? a.matchingGames : []).filter((x: any) => sameLeague(x?.league, league)).slice(0, 6).map((x: any) => {
        const home = oddsWithBook(x.bestHomeML, x.bestHomeMLBook), away = oddsWithBook(x.bestAwayML, x.bestAwayMLBook);
        return {
          game_id: String(x.gameId), league: name(x.league), game: matchup({ away: name(x.awayTeam), home: name(x.homeTeam) }), start_et: etText(x.gameTime),
          ...(home || away ? { best_moneyline: { home, away } } : {}), url: gameUrl(String(x.gameId), tool),
        };
      }),
    })).filter((a: any) => a.angle && a.games.length).slice(0, 12);
    return {
      angles, url,
      summary: angles.length ? `${angles.length} angle${angles.length === 1 ? "" : "s"} match today's games: ${angles.slice(0, 4).map((a: any) => `${a.angle} (${a.games.length} game${a.games.length === 1 ? "" : "s"})`).join("; ")}.` : "No angles match today's games.",
    };
  },
};

// ── same_game_parlays ────────────────────────────────────────────────────────
const sameGameParlays: ToolDef = {
  name: "same_game_parlays",
  title: "Same-game parlays",
  description: "Use this when someone is building a same-game parlay. Returns, for one game, which outcomes tend to happen together (or not).",
  input: { game_id: GAME_ID }, readOnly: true, anonymous: false,
  async run(args, ctx) {
    const tool = "same_game_parlays";
    const id = gameIdArg(args.game_id);
    if (!id) return badGame(tool);
    const url = pageUrl("/#/sgp", tool);
    const res = await ctx.app.get(`/api/games/${encodeURIComponent(id)}/correlations`);
    if (res.status === 404) return noSuchGame(tool);
    const gate = gateOf(res, tool, url, "Same-game parlays", ctx.who);
    if (gate) return gate;
    const b = res.body ?? {};
    const pairs = (Array.isArray(b.correlations) ? b.correlations : []).slice(0, 10).map((c: any) => ({
      leg_1: cleanSentence(c.leg1, 100), leg_2: cleanSentence(c.leg2, 100),
      together: /neg|inverse|opposite/i.test(String(c.direction ?? "")) ? "less likely together" : "more likely together",
      strength: typeof c.correlation === "number" ? Math.round(c.correlation * 100) / 100 : null,
      why: cleanSentence(c.explanation, 240),
    })).filter((p: any) => p.leg_1 && p.leg_2);
    const m = matchup({ away: name(b.awayTeam), home: name(b.homeTeam) });
    return {
      game_id: id, league: name(b.league), game: m, pairs, url,
      summary: pairs.length ? `${m}: ${pairs.slice(0, 3).map((p: any) => `${p.leg_1} + ${p.leg_2} (${p.together})`).join("; ")}.` : `${m}: no same-game pairs to show.`,
    };
  },
};

// ── player_props ─────────────────────────────────────────────────────────────
const playerProps: ToolDef = {
  name: "player_props",
  title: "Player props",
  description: "Use this when someone asks about player props on one game. Returns the line, the over and under odds with the sportsbook, and our lean and the chance we give the over where the member's plan shows them.",
  input: { game_id: GAME_ID, player: z.string().max(60).optional().describe("Only this player (part of the name is fine).") },
  readOnly: true, anonymous: false,
  async run(args, ctx) {
    const tool = "player_props";
    const id = gameIdArg(args.game_id);
    if (!id) return badGame(tool);
    const url = pageUrl("/#/props", tool);
    const res = await ctx.app.get(`/api/games/${encodeURIComponent(id)}/props`);
    if (res.status === 404) return noSuchGame(tool);
    const gate = gateOf(res, tool, url, "Player props", ctx.who);
    if (gate) return gate;
    const d = await detailFor(ctx, id);
    const ours = new Map<string, any>();
    for (const r of d.propRows ?? []) if (String(r?.game_id) === id) ours.set(`${String(r.pn).toLowerCase()}|${r.mk}`, r);
    const who = typeof args.player === "string" ? args.player.toLowerCase() : null;
    const b = res.body ?? {};
    const props = (Array.isArray(b.props) ? b.props : [])
      .filter((p: any) => !who || String(p?.player ?? "").toLowerCase().includes(who))
      .slice(0, 30)
      .map((p: any) => {
        const base = { player: name(p.player), market: name(p.marketLabel) };
        if (p.locked === true) return { ...base, locked: true, opens_with: planName(Math.min(3, ctx.who.level + 1)), plans_url: plansUrl(tool) };
        const o = ours.get(`${String(p.player).toLowerCase()}|${p.marketKey}`);
        const op = o && typeof o.op === "number" ? o.op : null;
        const lean = o ? (o.rs === "U" || o.rs === "under" ? "under" : o.rs === "O" || o.rs === "over" ? "over" : null) : null;
        return {
          ...base, line: typeof p.line === "number" ? p.line : null,
          over_odds: oddsWithBook(p.overOdds, p.bookKey), under_odds: oddsWithBook(p.underOdds, p.bookKey),
          ...(op != null ? { our_over_pct: pct1(op, true) } : {}), ...(lean ? { lean } : {}),
        };
      });
    const open = props.filter((p: any) => !p.locked);
    const m = matchup({ away: name(b.awayTeam), home: name(b.homeTeam) });
    return {
      game_id: id, league: name(b.league), game: m, props, url,
      summary: `${m}: ${open.length} player prop${open.length === 1 ? "" : "s"}${props.length > open.length ? ` (${props.length - open.length} more on ${planName(Math.min(3, ctx.who.level + 1))}: ${plansUrl(tool)})` : ""}.${open.slice(0, 3).map((p: any) => ` ${p.player} ${p.market} ${p.line ?? ""}${p.over_odds ? `, over ${oddsAt(p.over_odds)}` : ""}${p.our_over_pct != null ? `; we give the over a ${pctText(p.our_over_pct)} chance` : ""}.`).join("")}`.replace(/\s+/g, " "),
    };
  },
};

// ── prop_scanner ─────────────────────────────────────────────────────────────
const propScanner: ToolDef = {
  name: "prop_scanner",
  title: "Prop scanner",
  description: "Use this when someone asks which player props stand out today across every game. Returns props where our lean or the odds stand out, with the odds and the sportsbook.",
  input: { sport: SPORT }, readOnly: true, anonymous: false,
  async run(args, ctx) {
    const tool = "prop_scanner";
    const url = pageUrl("/#/scanner", tool);
    const league = leagueArg(args.sport);
    const res = await ctx.app.get("/api/prop-scanner");
    const gate = gateOf(res, tool, url, "The prop scanner", ctx.who);
    if (gate) return gate;
    const props = (Array.isArray(res.body?.props) ? res.body.props : []).filter((p: any) => sameLeague(p?.league, league)).slice(0, 25).map((p: any) => {
      const lean = p.recommendation === "Under" ? "under" : "over";
      return {
        game_id: String(p.gameId), league: name(p.league), game: matchup({ away: name(p.awayTeam), home: name(p.homeTeam) }),
        player: name(p.player), market: name(p.market), line: typeof p.line === "number" ? p.line : null, lean,
        odds: oddsWithBook(lean === "under" ? p.underOdds : p.overOdds, p.book),
        kind: p.basis === "published_pick" ? "our lean" : "odds gap",
        ...(p.basis === "published_pick" && typeof p.modelPct === "number" ? { our_chance_pct: pct1(p.modelPct) } : {}),
        above_needed_pct: pct1(p.edge), url: gameUrl(String(p.gameId), tool),
      };
    });
    return {
      props, url,
      summary: props.length ? `${props.length} prop${props.length === 1 ? "" : "s"} stand out. Top: ${props.slice(0, 3).map((p: any) => `${p.player} ${p.lean} ${p.line ?? ""} ${(p.market ?? "").toLowerCase()}${p.odds ? `, ${oddsAt(p.odds)}` : ""}`.replace(/\s+/g, " ")).join("; ")}.` : "No props stand out right now.",
    };
  },
};

// ── injuries ─────────────────────────────────────────────────────────────────
const injuries: ToolDef = {
  name: "injuries",
  title: "Injuries",
  description: "Use this when someone asks who is hurt or out for today's games. Returns the player, team and status; on Pro and up also how much it matters, in our words (Elite adds the points of win chance). Filter by sport, team or game.",
  input: { sport: SPORT, team: z.string().max(60).optional(), game_id: GAME_ID.optional() }, readOnly: true, anonymous: false,
  async run(args, ctx) {
    const tool = "injuries";
    const url = pageUrl("/#/injuries", tool);
    const res = await ctx.app.get("/api/injury-feed");
    const gate = gateOf(res, tool, url, "The injury report", ctx.who);
    if (gate) return gate;
    const league = leagueArg(args.sport);
    const team = typeof args.team === "string" ? args.team.toLowerCase() : null;
    const id = gameIdArg(args.game_id);
    // J TG 7614/7620 (12-23): the app sends `impactLevel` to Pro and up and `winChancePts` to Elite; below Pro neither.
    const IMPACT: Record<string, string> = { Big: "a big loss", Some: "matters some", Small: "a small loss" };
    const list = (Array.isArray(res.body?.injuries) ? res.body.injuries : [])
      .filter((r: any) => sameLeague(r?.league, league) && (!team || String(r?.team ?? "").toLowerCase().includes(team)) && (!id || String(r?.gameId) === id))
      .slice(0, 40)
      .map((r: any) => ({
        player: name(r.player), team: name(r.team), league: name(r.league), position: name(r.position), status: name(r.status),
        how_much_it_matters: IMPACT[String(r.impactLevel)] ?? null,
        ...(IMPACT[String(r.impactLevel)] && r.winChancePts != null && Number.isFinite(Number(r.winChancePts)) && Number(r.winChancePts) > 0 ? { win_chance_points: Number(r.winChancePts) } : {}),
        game_id: r.gameId ? String(r.gameId) : null, opponent: name(r.opponent),
      }));
    return {
      injuries: list, url,
      summary: list.length ? `${list.length} injur${list.length === 1 ? "y" : "ies"}. ${list.slice(0, 5).map((r: any) => `${r.player} (${r.team}): ${r.status}`).join("; ")}.` : "No injuries listed for that filter.",
    };
  },
};

// ── matchup_facts ────────────────────────────────────────────────────────────
const FACT_NAME: Record<string, string> = {
  su: "season record", ats: "against the spread", ou: "over/under record", venue: "home/away record",
  last5: "last 5 games", last5_ats: "last 5 against the spread", rest: "rest",
};
const matchupFacts: ToolDef = {
  name: "matchup_facts",
  title: "Matchup facts",
  description: "Use this when someone asks for the plain facts on one game: each team's record, rest and recent form, home/away record, and record against the spread where the member's plan shows it.",
  input: { game_id: GAME_ID }, readOnly: true, anonymous: false,
  async run(args, ctx) {
    const tool = "matchup_facts";
    const id = gameIdArg(args.game_id);
    if (!id) return badGame(tool);
    const url = gameUrl(id, tool);
    const res = await ctx.app.get(`/api/games/${encodeURIComponent(id)}/facts`);
    const gate = gateOf(res, tool, url, "Matchup facts", ctx.who);
    if (gate) return gate;
    const b = res.body ?? {};
    const facts = (Array.isArray(b.facts) ? b.facts : []).map((f: any) => {
      const m = /^(home|away)_(.+)$/.exec(String(f?.id ?? ""));
      const key = m ? m[2] : String(f?.id ?? "");
      const fact = FACT_NAME[key];
      if (!fact) return null;
      return {
        team: m ? (m[1] === "home" ? name(b.home) : name(b.away)) : null, fact,
        value: cleanSentence(String(f.value ?? ""), 40), sentence: cleanSentence(f.text, 200),
      };
    }).filter((f: any) => f && (f.value || f.sentence));
    const m = matchup({ away: name(b.away), home: name(b.home) });
    const locked = b.locked === true;
    return {
      game_id: id, league: name(b.league), game: m, facts, url,
      ...(locked ? { more_facts: "open this game with open_breakdown, or Pro shows every game", plans_url: plansUrl(tool) } : {}),
      summary: `${m}: ${facts.slice(0, 4).map((f: any) => f.sentence ?? `${f.team} ${f.fact}: ${f.value}`).join(" ")}${locked ? ` More facts show once you open this game (open_breakdown) or on Pro: ${plansUrl(tool)}` : ""}`.trim(),
    };
  },
};

// ── likely_scores ────────────────────────────────────────────────────────────
const likelyScores: ToolDef = {
  name: "likely_scores",
  title: "Likely scores",
  description: "Use this when someone asks for the most likely final score of one soccer, NHL or MLB game. Returns the likeliest scores with each one's chance, where the member's plan shows our chance on that game.",
  input: { game_id: GAME_ID }, readOnly: true, anonymous: false,
  async run(args, ctx) {
    const tool = "likely_scores";
    const id = gameIdArg(args.game_id);
    if (!id) return badGame(tool);
    const url = gameUrl(id, tool);
    const found = await findGame(ctx, id);
    if (!found && !(await detailFor(ctx, id)).q) return noSuchGame(tool);
    const g = await gameOr(ctx, id);
    const lg = String(g.league ?? "").toUpperCase();
    if (g.league && !(lg === "NHL" || lg === "MLB" || isSoccer(g.league, g.sport_key))) {
      return { available: false, url, summary: "Likely scores are for soccer, NHL and MLB games only." };
    }
    const res = await ctx.app.get("/api/cc/score-sim", { ids: id });
    const gate = gateOf(res, tool, url, "Likely scores", ctx.who);
    if (gate) return gate;
    const sim = res.body?.sims?.[id];
    const m = matchup(g);
    if (!sim) {
      const d = await detailFor(ctx, id);
      if (d.q?.locked === true) {
        if (d.q.unlock === "open" || d.q.lockReason === "read") return openLocked(tool, url, `Likely scores for ${m}`, { game_id: id });
        return planLocked(tool, d.q.requiredLevel, url, `Likely scores for ${m}`, { game_id: id });
      }
      return { game_id: id, scores: [], url, summary: `${m}: no likely scores yet for this game.` };
    }
    const total = typeof sim.runs === "number" && sim.runs > 0 ? sim.runs : null;
    const scores = (Array.isArray(sim.top) ? sim.top : []).slice(0, 6).map((t: any) => Array.isArray(t) && total ? {
      home: t[0], away: t[1], chance_pct: pct1((Number(t[2]) / total) * 100),
    } : null).filter(Boolean);
    return {
      game_id: id, league: g.league, away: g.away, home: g.home, start_et: g.start_et, scores, url,
      summary: scores.length ? `${m}, most likely final scores: ${scores.slice(0, 4).map((s: any) => `${g.away ?? "away"} ${s.away}, ${g.home ?? "home"} ${s.home} (${pctText(s.chance_pct)})`).join("; ")}.` : `${m}: no likely scores yet.`,
    };
  },
};

// ── my_bets ──────────────────────────────────────────────────────────────────
const myBets: ToolDef = {
  name: "my_bets",
  title: "My bets",
  description: "Use this when the member asks how their own bets are doing. Returns the bets they logged in their EducatedBets bet tracker, newest first, with their overall record.",
  input: {}, readOnly: true, anonymous: false,
  async run(_args, ctx) {
    const tool = "my_bets";
    const url = pageUrl("/#/bets", tool);
    const res = await ctx.app.get("/api/bets");
    const gate = gateOf(res, tool, url, "Your bets", ctx.who);
    if (gate) return gate;
    const rows: any[] = Array.isArray(res.body) ? res.body : [];
    const bets = rows.slice(0, 25).map((r) => ({
      bet: cleanSentence(r.description, 120), league: name(r.league), market: name(r.betType), stake: typeof r.stake === "number" ? r.stake : Number(r.stake) || null,
      status: name(r.status), profit: r.profit == null ? null : Number(r.profit), placed_et: etText(r.placedAt), game_id: r.gameId ? String(r.gameId) : null,
    }));
    const perf = await ctx.app.get("/api/bets/performance");
    const o = perf.status === 200 ? perf.body?.overall ?? null : null;
    const record = o ? { wins: o.wins ?? 0, losses: o.losses ?? 0, pushes: o.pushes ?? 0, win_rate_pct: typeof o.winRate === "number" ? pct1(o.winRate, true) : null, profit: typeof o.totalProfit === "number" ? Math.round(o.totalProfit * 100) / 100 : null } : null;
    return {
      bets, record, url,
      summary: rows.length ? `You have ${rows.length} logged bet${rows.length === 1 ? "" : "s"}.${record ? ` Record ${record.wins}-${record.losses}${record.pushes ? `-${record.pushes}` : ""}.` : ""}` : "You have no logged bets yet.",
    };
  },
};

// ── custom_alerts ────────────────────────────────────────────────────────────
const customAlerts: ToolDef = {
  name: "custom_alerts",
  title: "Custom alerts",
  description: "Use this when the member asks which alerts they have set up on EducatedBets. Lists them (list only; create or change them on the site).",
  input: {}, readOnly: true, anonymous: false,
  async run(_args, ctx) {
    const tool = "custom_alerts";
    const url = pageUrl("/#/alerts", tool);
    const res = await ctx.app.get("/api/alert-rules");
    const gate = gateOf(res, tool, url, "Custom alerts", ctx.who);
    if (gate) return gate;
    const alerts = (Array.isArray(res.body) ? res.body : []).slice(0, 25).map((r: any) => ({
      name: cleanSentence(r.name, 80) ?? "An alert", league: name(r.league), watches: cleanSentence(String(r.metric ?? "").replace(/_/g, " "), 60),
      rule: cleanSentence(`${r.operator ?? ""} ${r.threshold ?? ""}`, 40), on: r.enabled !== false, last_fired_et: etText(r.lastTriggered),
    }));
    return {
      alerts, url,
      summary: alerts.length ? `You have ${alerts.length} custom alert${alerts.length === 1 ? "" : "s"}: ${alerts.slice(0, 5).map((a: any) => a.name).join("; ")}.` : "You have no custom alerts yet.",
    };
  },
};

export const MEMBER_TOOLS: ToolDef[] = [
  myPlan, gameLean, breakdown, openBreakdown, bestOdds, betterOdds, leansByValue, lineHistory, betaTests, simLab,
  angleScreener, sameGameParlays, playerProps, propScanner, injuries, matchupFacts, likelyScores, myBets, customAlerts,
];
export { memberPlanLabel };
