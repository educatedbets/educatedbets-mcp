/** Anonymous tools: what a signed-out visitor sees on the site. A member key changes nothing here except the closing line. */
import { z } from "zod";
import {
  bookTitle, cleanList, cleanSentence, etDate, etDayText, etHour, etText, etTimeText, gameUrl, hasStarted, intText, lineText, name, oddsAt,
  oddsText, oddsWithBook, pageUrl, pct1, pctText, plansUrl, SITE,
} from "../wording";
import {
  type Answer, type ToolCtx, type ToolDef, amountText, findGame, gameFromRow, gameIdArg, gateOf, leagueArg, matchup, noSuchGame,
  planLocked, quiet, sameLeague, splitMatchup, unavailableNow, unknownSport,
} from "./common";

const SPORT = z.string().max(24).optional().describe('League code, e.g. "NBA", "NFL", "NHL", "NCAAB", "NCAAF", "MLB", "UFC" or "soccer". Leave out for every sport.');
const GAME_ID = z.string().max(80).describe("The game_id from todays_games.");

// ── todays_games ─────────────────────────────────────────────────────────────
type GameOut = { game_id: string; league: string | null; away: string | null; home: string | null; start_et: string | null; status: string; score?: { away: number; home: number }; url: string };
function shapeGames(rows: any[], league: string | null, ctx: ToolCtx, tool: string): GameOut[] {
  return rows
    .filter((g) => sameLeague(g?.league, league, g?.sportKey))
    .map((g) => gameFromRow(g, ctx.now))
    .sort((a, b) => String(a.game_time).localeCompare(String(b.game_time)))
    .slice(0, 60)
    .map((g) => ({
      game_id: g.game_id, league: g.league, away: g.away, home: g.home, start_et: g.start_et, status: g.status,
      ...(g.status !== "scheduled" && g.away_score != null && g.home_score != null ? { score: { away: g.away_score, home: g.home_score } } : {}),
      url: gameUrl(g.game_id, tool),
    }));
}
const leagueCounts = (games: GameOut[]): string => {
  const by = new Map<string, number>();
  for (const g of games) by.set(g.league ?? "Other", (by.get(g.league ?? "Other") ?? 0) + 1);
  return [...by.entries()].map(([l, n]) => `${l} ${n}`).join(", ");
};
/** "3 final, 9 under way" (the site's words; the field value stays "live"). */
const stateCounts = (games: GameOut[]): string => {
  const n = (s: string) => games.filter((g) => g.status === s).length;
  return [[n("final"), "final"], [n("live"), "under way"], [n("scheduled"), "scheduled"]].filter(([c]) => c).map(([c, w]) => `${c} ${w}`).join(", ");
};
const plural = (n: number, w: string) => `${intText(n)} ${w}${n === 1 ? "" : "s"}`;

const todaysGames: ToolDef = {
  name: "todays_games",
  title: "Today's games",
  description: "Use this when someone asks what games are on today or tomorrow, a start time or a score. Returns each game's teams, start time (US Eastern), whether it is scheduled, under way or final, the score, a game_id for the other tools and a link to the game's page. Late in the evening (US Eastern) it also lists the next day's games.",
  input: { sport: SPORT, day: z.enum(["today", "tomorrow"]).optional().describe("Default today (US Eastern).") },
  readOnly: true, anonymous: true,
  async run(args, ctx) {
    const tool = "todays_games";
    const league = leagueArg(args.sport);
    const bad = unknownSport(league, tool);
    if (bad) return bad;
    const url = ctx.who.anon ? pageUrl("/betting-splits", tool) : pageUrl("/", tool);
    const tomorrow = args.day === "tomorrow";
    const res = tomorrow ? await ctx.app.get("/api/games/tomorrow") : await ctx.app.get("/api/games/today", { league: "ALL" });
    const gate = gateOf(res, tool, url, "The schedule", ctx.who);
    if (gate) return gate;
    const rows: any[] = tomorrow ? (Array.isArray(res.body?.games) ? res.body.games : []) : Array.isArray(res.body) ? res.body : [];
    const games = shapeGames(rows, league, ctx, tool);
    const label = tomorrow ? "tomorrow" : "today";
    const dayText = etDayText(ctx.now + (tomorrow ? 86_400_000 : 0));
    const what = league ? `${league} game` : "game";
    let summary = games.length
      ? `${plural(games.length, what)} ${label} (${dayText}): ${stateCounts(games)}${league ? "" : ` (${leagueCounts(games)})`}.`
      : `No ${league ? `${league} ` : ""}games ${label} (${dayText}).`;
    let nextDay: { date_et: string; games: GameOut[] } | null = null;
    if (!tomorrow) {
      const h = etHour(ctx.now);
      if (h >= 16) summary += " Games that finished earlier today may have left this list; results shows how our leans on them did.";
      const scheduled = games.filter((g) => g.status === "scheduled").length;
      // Late at night "today" is mostly done: the next day's slate comes with it (cold read #17).
      if (h >= 21 || (h >= 17 && scheduled === 0)) {
        const tm = await ctx.app.get("/api/games/tomorrow");
        const next = shapeGames(Array.isArray(tm.body?.games) ? tm.body.games : [], league, ctx, tool);
        if (next.length) {
          nextDay = { date_et: etDate(new Date(ctx.now + 86_400_000)), games: next };
          summary += ` Tomorrow (${etDayText(ctx.now + 86_400_000)}): ${plural(next.length, what)}${league ? "" : ` (${leagueCounts(next)})`}${next[0].start_et ? `, the first at ${next[0].start_et}` : ""}.`;
        }
      }
    }
    const out: Answer = {
      day: label, date_et: etDate(new Date(ctx.now + (tomorrow ? 86_400_000 : 0))), games, ...(nextDay ? { next_day: nextDay } : {}), url, summary,
    };
    return games.length || nextDay ? out : quiet(out);
  },
};

// ── lean_of_the_day ──────────────────────────────────────────────────────────
const leanOfTheDay: ToolDef = {
  name: "lean_of_the_day",
  title: "Lean of the day",
  description: "Use this when someone asks which side EducatedBets leans to today, or wants one game looked at in full. Returns the one game whose full breakdown is public: the side, our chance for it, the posted odds with the sportsbook, the chance those odds need to break even, the reasons, and the result once the game ends. Late in the evening (US Eastern) it is the next day's game; for_date_et says which day. A lean is our read, never a sure thing.",
  input: {},
  readOnly: true, anonymous: true,
  async run(_args, ctx) {
    const tool = "lean_of_the_day";
    const res = await ctx.app.get("/api/free-matchup");
    const url = pageUrl("/free-game", tool);
    if (res.status === 404) return { available: false, url, summary: "There is no Lean of the day yet today. It is posted once the day's games are read." };
    const gate = gateOf(res, tool, url, "The Lean of the day", ctx.who);
    if (gate) return gate;
    const d = res.body ?? {};
    const pageLink = typeof d.path === "string" && d.path.startsWith("/") ? pageUrl(d.path, tool) : url;
    const g = { away: name(d.awayTeam), home: name(d.homeTeam) };
    const status = d.status === "final" ? "final" : d.status === "in_progress" ? "under way" : "scheduled";
    const p = d.pick && typeof d.pick === "object" ? d.pick : null;
    const lean = p ? {
      side: name(p.bet), market: name(p.betType),
      our_chance_pct: d.modelState === "none" ? null : pct1(p.modelPct),
      posted_odds: oddsWithBook(p.odds, p.bookTitle ?? p.book),
    } : null;
    const args = d.reasoning?.arguments ?? {};
    const result = d.result && typeof d.result === "object" ? {
      final_score: name(d.result.finalScore),
      outcome: d.result.won === true ? "won" : d.result.won === false ? "lost" : "push or no result",
    } : null;
    const forDate = etDayText(d.gameTime);
    const time = etTimeText(d.gameTime);
    const head = `Lean of the day${forDate ? ` for ${forDate}` : ""}:`;
    let summary: string;
    if (!lean || !p) summary = `${head} ${matchup(g)}${time ? `, ${time}` : ""}. No lean is posted on this game yet.`;
    else {
      const w = leanWords(p, args.pick, g);
      summary = `${head} ${w.side}, ${w.against}${time ? `, ${time}` : ""}.`;
      if (lean.our_chance_pct != null) summary += ` We give ${w.chanceOf} a ${pctText(lean.our_chance_pct)} chance${w.chanceTail}.`;
      if (lean.posted_odds) {
        const be = breakEvenPct(lean.posted_odds.odds);
        summary += ` Posted odds: ${oddsAt(lean.posted_odds)}; a bet at those odds needs to win ${pctText(be)} of the time to break even.`;
      }
      summary += " A lean is not a sure thing.";
      if (status === "under way") summary += " The game is under way.";
      if (status === "final" && result) summary += ` Final${result.final_score ? ` ${result.final_score}` : ""}: the lean ${result.outcome}.`;
    }
    summary += " The full breakdown of this game is open to everyone (link below).";
    // Same voice as the summary: "we", never "the model" (cold read #14).
    const ours = (xs: string[]) => xs.map((x) => x.replace(/\bthe model\b/gi, "our model"));
    const reasonsFor = ours(cleanList(args.for, 3)), reasonsAgainst = ours(cleanList(args.against, 1));
    return {
      game_id: name(d.gameId), league: name(d.league), for_date_et: forDate, away: g.away, home: g.home, start_et: etText(d.gameTime), status,
      lean: lean ? { ...lean, break_even_pct: lean.posted_odds ? breakEvenPct(lean.posted_odds.odds) : null } : null,
      reasons_for: reasonsFor,
      // An empty list would read as "nothing against it": leave the field out (cold read #13).
      ...(reasonsAgainst.length ? { reasons_against: reasonsAgainst } : {}),
      result, url: pageLink, summary,
    };
  },
};

/** Break-even chance of American odds, one decimal. */
export function breakEvenPct(o: number): number {
  return pct1(o < 0 ? (Math.abs(o) / (Math.abs(o) + 100)) * 100 : (100 / (o + 100)) * 100) as number;
}

/** The lean in words: "the Minnesota Wild to win, against the Montréal Canadiens" / "the Wild -1.5" / "over 5.5". */
export function leanWords(p: any, shortPick: unknown, g: { away: string | null; home: string | null }) {
  const team = name(p.bet) ?? "";
  const other = name(p.otherBet) ?? (team === g.home ? g.away : g.home) ?? "the other side";
  const short = typeof shortPick === "string" && /^the\s/i.test(shortPick) ? name(shortPick)! : `the ${team.replace(/\s+[+-]?\d+(\.\d+)?$/, "")}`;
  const bt = String(p.betType ?? "").toLowerCase();
  if (bt === "spread") {
    const line = /([+-]\d+(\.\d+)?)\s*$/.exec(team)?.[1] ?? (typeof p.line === "number" ? lineText(p.line) : "");
    const s = `${short}${line ? ` ${line}` : ""}`;
    return { side: s, against: `against the ${other.replace(/\s+[+-]?\d+(\.\d+)?$/, "")}`, chanceOf: short, chanceTail: line ? ` to cover ${line}` : " to cover" };
  }
  if (bt === "total" || bt === "over" || bt === "under" || /^(over|under)\b/i.test(team)) {
    const s = team.toLowerCase().replace(/^(over|under)/i, (m) => m.toLowerCase());
    return { side: s, against: `in ${matchup(g)}`, chanceOf: `the ${s.split(" ")[0]}`, chanceTail: "" };
  }
  return { side: `the ${team} to win`, against: `against the ${other}`, chanceOf: short, chanceTail: " to win" };
}

// ── line_moves ───────────────────────────────────────────────────────────────
interface Teams { away: string | null; home: string | null; league?: string | null; sport_key?: string | null }
/**
 * Opened and now, in numbers (cold read #21-#25): the spread from the favourite's side ("the Packers opened -3 and
 * are -3.5 now"), the total as two numbers (no unit, so hockey and soccer goals and baseball runs read right).
 */
/**
 * The sportsbook a market's move is measured at (2026-12-23): open and now must be the SAME book. The main app sends
 * per-market books (spreadBook / totalBook); older payloads only `book`. Two different books named → no move for that
 * market (a Claude answer once said "the total dropped 3 points": FanDuel's opener against DraftKings' line now).
 * Undefined = no book named on either end (reported, without a book).
 */
export function moveBook(open: any, now: any, market: "spread" | "total"): string | null | undefined | false {
  const key = market === "spread" ? "spreadBook" : "totalBook";
  const o = open?.[key] ?? open?.book ?? null, n = now?.[key] ?? now?.book ?? null;
  if (o && n) return o === n ? bookTitle(o) : false;
  // Only one end names a book (e.g. a consensus opener with none): not provably the same book, so no move.
  return !o && !n && !open?.basis ? undefined : false;
}
export function describeLine(ls: any, g: Teams) {
  const open = ls?.open ?? null, now = ls?.now ?? null;
  const out: { spread?: Record<string, unknown>; total?: Record<string, unknown>; sentences: string[] } = { sentences: [] };
  const sb = moveBook(open, now, "spread");
  if (typeof open?.spread === "number" && typeof now?.spread === "number" && sb !== false) {
    const homeFav = now.spread <= 0;
    const team = (homeFav ? g.home : g.away) ?? (homeFav ? "the home team" : "the away team");
    const o = lineText(homeFav ? open.spread : -open.spread)!, n = lineText(homeFav ? now.spread : -now.spread)!;
    const at = sb ? ` at ${sb}` : "";
    out.spread = { team, opened: o, now: n, ...(sb ? { sportsbook: sb } : {}) };
    out.sentences.push(o === n ? `The spread${at} has not moved: ${team} ${n}.` : `${team} opened ${o} on the spread${at} and are ${n} now.`);
  }
  const tb = moveBook(open, now, "total");
  if (typeof open?.total === "number" && typeof now?.total === "number" && tb !== false) {
    const at = tb ? ` at ${tb}` : "";
    out.total = { opened: open.total, now: now.total, ...(tb ? { sportsbook: tb } : {}) };
    out.sentences.push(open.total === now.total ? `The total${at} has not moved from ${now.total}.` : `The total${at} opened ${open.total} and is ${now.total} now.`);
  }
  return out;
}

const lineMoves: ToolDef = {
  name: "line_moves",
  title: "Line moves",
  description: "Use this when someone asks how a line has moved. With a game_id: the spread and the total when they opened and now, and where each reading came from. Without: the biggest moves on upcoming games, each with its opening and current numbers.",
  input: { game_id: GAME_ID.optional(), sport: SPORT },
  readOnly: true, anonymous: true,
  async run(args, ctx) {
    const tool = "line_moves";
    const given = typeof args.game_id === "string" && args.game_id.trim() !== "";
    const id = gameIdArg(args.game_id);
    if (given && !id) return noSuchGame(tool);
    if (id) {
      const url = gameUrl(id, tool);
      const res = await ctx.app.get(`/api/games/${encodeURIComponent(id)}/line-movement`);
      const gate = gateOf(res, tool, url, "This game's line moves", ctx.who);
      if (gate) return gate;
      const g = (await findGame(ctx, id)) ?? { away: null, home: null, league: null, start_et: null, sport_key: null };
      const ls = res.body?.lineState ?? null;
      const d = describeLine(ls, g);
      const moves = [
        ...(d.spread ? [{ market: "spread", ...d.spread }] : []),
        ...(d.total ? [{ market: "total", ...d.total }] : []),
      ];
      const note = " Each move is one sportsbook's opening line against its own line now.";
      return {
        game_id: id, league: g.league, away: g.away, home: g.home, start_et: g.start_et,
        ...(moves.length ? { opened_et: etText(ls?.open?.at) } : {}), moves, url,
        summary: moves.length ? `${matchup(g)}: ${d.sentences.join(" ")}${note}` : `${matchup(g)}: no line move recorded yet (we only compare a sportsbook's opening line with the same sportsbook's line now).`,
      };
    }
    const league = leagueArg(args.sport);
    const bad = unknownSport(league, tool);
    if (bad) return bad;
    const res = await ctx.app.get("/api/free/line-movements");
    const gate = gateOf(res, tool, pageUrl("/", tool), "Line moves", ctx.who);
    if (gate) return gate;
    const rows: any[] = Array.isArray(res.body?.movements) ? res.body.movements : [];
    const picked = rows.filter((r) => sameLeague(r?.league, league)).slice(0, 10);
    const games = await Promise.all(picked.map(async (r) => {
      const t = { ...splitMatchup(r.matchup), league: name(r.league) };
      const gid = String(r.gameId);
      const one = await ctx.app.get(`/api/games/${encodeURIComponent(gid)}/line-movement`);
      const ls = one.status === 200 ? one.body?.lineState ?? null : null;
      const d = describeLine(ls, t);
      let sentence: string;
      if (d.sentences.length) sentence = `${matchup(t)}: ${d.sentences.join(" ")}`;
      else {
        // No opening/now pair to show: the size of the move, in the sport's unit.
        const parts: string[] = [];
        if (typeof r.spreadMove === "number" && r.spreadMove !== 0) parts.push(`the spread has moved ${amountText(r.spreadMove, t.league)}`);
        if (typeof r.totalMove === "number" && r.totalMove !== 0) parts.push(`the total has moved ${amountText(r.totalMove, t.league)} ${r.totalMove > 0 ? "up" : "down"}`);
        sentence = parts.length ? `${matchup(t)}: ${parts.join(" and ")} since it opened.` : `${matchup(t)}: no move since it opened.`;
      }
      return {
        game_id: gid, league: t.league, away: t.away, home: t.home, start_et: etText(r.gameTime),
        ...(d.spread ? { spread: d.spread } : {}), ...(d.total ? { total: d.total } : {}),
        sentence, url: gameUrl(gid, tool),
      };
    }));
    const url = games.length ? games[0].url : pageUrl("/", tool);
    if (!games.length) return quiet({ games, url, summary: `No notable line moves on upcoming${league ? ` ${league}` : ""} games right now.` });
    return { games, url, summary: `The biggest line moves on upcoming games: ${games.map((g) => g.sentence).join(" ")}` };
  },
};

// ── results ──────────────────────────────────────────────────────────────────
const isPropRow = (r: any): boolean => /^prop/i.test(String(r?.betType ?? ""));
/** "Philadelphia Flyers" on a moneyline reads "Philadelphia Flyers to win" (cold read #28). */
function resultLean(r: any): string | null {
  const s = cleanSentence(r.pick, 120);
  if (!s) return null;
  return /^(moneyline|h2h|ml)$/i.test(String(r.betType ?? "")) && !/\bto win\b/i.test(s) ? `${s.replace(/\s+ML$/i, "")} to win` : s;
}
const results: ToolDef = {
  name: "results",
  title: "Results",
  description: "Use this when someone asks how EducatedBets' latest leans finished. Returns each game, the lean and whether it won or lost. Game results only unless include_props is true.",
  input: { sport: SPORT, include_props: z.boolean().optional().describe("Also list player-prop leans. Default false.") },
  readOnly: true, anonymous: true, noClosingLine: true,
  async run(args, ctx) {
    const tool = "results";
    const url = pageUrl("/report-card", tool);
    const league = leagueArg(args.sport);
    const bad = unknownSport(league, tool);
    if (bad) return bad;
    const res = await ctx.app.get("/api/public-picks-record");
    const gate = gateOf(res, tool, url, "Results", ctx.who);
    if (gate) return gate;
    const rows: any[] = Array.isArray(res.body?.recent) ? res.body.recent : [];
    const list = rows
      .filter((r) => args.include_props === true || !isPropRow(r))
      .filter((r) => sameLeague(r?.sport, league))
      .filter((r) => r?.won === true || r?.won === false)
      .slice(0, 20)
      .map((r) => ({
        game_id: name(r.gameId), league: name(String(r.sport ?? "").toUpperCase()), game: matchup({ away: name(r.awayTeam), home: name(r.homeTeam) }),
        lean: resultLean(r), result: r.won ? "won" : "lost", start_et: etText(r.gameTime),
        url: r.gameId ? gameUrl(String(r.gameId), tool) : url,
      }));
    const w = list.filter((x) => x.result === "won").length;
    const head = list.length
      ? `Our last ${plural(list.length, "settled lean")}${league ? ` in ${league}` : ""}: ${intText(w)} won, ${intText(list.length - w)} lost.`
      : league ? `None of our latest settled leans are ${league}. For the ${league} record use track_record with sport ${league}.` : "No settled leans to show yet.";
    return {
      scope: args.include_props === true ? "game results and player props" : "game results only",
      results: list, url,
      summary: `${head} Every settled lean is public: ${url}.`,
    };
  },
};

// ── track_record ─────────────────────────────────────────────────────────────
type Rec = { wins?: number; losses?: number; total?: number; winRate?: number };
const recOut = (r: Rec | null | undefined) => r && typeof r.wins === "number" ? {
  wins: r.wins, losses: r.losses ?? 0, win_rate_pct: pct1(r.winRate ?? (r.total ? (r.wins / r.total) * 100 : null)),
} : null;
const NOT_PROFIT = "Favourites win more often and pay less, so a win rate is not a profit figure.";
const dateText = (ymd: string | null): string | null =>
  ymd ? new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : null;
const trackRecord: ToolDef = {
  name: "track_record",
  title: "Track record",
  description: "Use this when someone asks how accurate EducatedBets has been. Returns wins and losses overall, for the last 7 and 30 days and this month, and the date the record starts; with a sport, that league's record this season by market. Game results only unless include_props is true. Every settled lean is public.",
  input: { sport: SPORT, include_props: z.boolean().optional().describe("Include player-prop leans. Default false (game results only).") },
  readOnly: true, anonymous: true, noClosingLine: true,
  async run(args, ctx) {
    const tool = "track_record";
    const url = pageUrl("/report-card", tool);
    const league = leagueArg(args.sport);
    const bad = unknownSport(league, tool);
    if (bad) return bad;
    const withProps = args.include_props === true;
    const scope = withProps ? "game results and player props" : "game results";
    const strokes = await ctx.app.get("/api/record-strokes");
    const strokeRows: any[] = Array.isArray(strokes.body?.games) ? strokes.body.games : [];
    if (league) {
      const res = await ctx.app.get("/api/season-record", { league });
      const gate = gateOf(res, tool, url, "The record", ctx.who);
      if (gate) return gate;
      const recs: any[] = Array.isArray(res.body?.records) ? res.body.records : [];
      // One start date only (cold read #30): no per-market clock times.
      const markets = recs
        .filter((r) => String(r?.league ?? "").toUpperCase() === league || !r?.league)
        .filter((r) => withProps || r?.market !== "props")
        .map((r) => ({ market: name(r.market), wins: Number(r.wins) || 0, losses: Number(r.losses) || 0, win_rate_pct: pct1(r.winPct) }));
      const w = markets.reduce((s, m) => s + m.wins, 0), l = markets.reduce((s, m) => s + m.losses, 0);
      // First settled date of the season: the earliest settled game in this league on or after the season's start.
      const seasonStart = recs.map((r) => String(r?.since ?? "").slice(0, 10)).filter(Boolean).sort()[0] ?? null;
      const first = strokeRows
        .filter((x: any) => Array.isArray(x) && String(x[2]).toUpperCase() === league && (!seasonStart || String(x[1]) >= seasonStart))
        .map((x: any) => String(x[1])).sort()[0] ?? seasonStart;
      const sinceText = dateText(first);
      const allRes = await ctx.app.get("/api/public-picks-record");
      const all = recOut(withProps ? allRes.body : allRes.body?.gameOnly);
      let summary = w + l
        ? `${league} ${scope}${sinceText ? ` since ${sinceText}` : " this season"}: ${intText(w)} won, ${intText(l)} lost (${pctText(pct1((w / (w + l)) * 100))}), each settled against the line we posted before the game. ${NOT_PROFIT}`
        : `No settled ${league} leans this season yet.`;
      if (all) summary += ` All sports, ${scope}: ${intText(all.wins)} won, ${intText(all.losses)} lost.`;
      summary += ` Every settled lean is public: ${url}.`;
      return {
        scope: withProps ? "game results and player props" : "game results only", league, since_date: first, markets, wins: w, losses: l,
        win_rate_pct: w + l ? pct1((w / (w + l)) * 100) : null, all_sports: all, url, summary,
      };
    }
    const res = await ctx.app.get("/api/public-picks-record");
    const gate = gateOf(res, tool, url, "The record", ctx.who);
    if (gate) return gate;
    const b = res.body ?? {};
    const src = withProps ? b : b.gameOnly ?? {};
    const all = recOut(src);
    if (!all) return unavailableNow(url);
    const first = strokeRows.filter((x: any) => Array.isArray(x)).map((x: any) => String(x[1])).filter(Boolean).sort()[0] ?? null;
    const sinceText = dateText(first);
    const l30 = recOut(src.last30);
    return {
      scope: withProps ? "game results and player props" : "game results only", since_date: first,
      overall: all, last_7_days: recOut(src.last7), last_30_days: l30, this_month: recOut(src.mtd), url,
      summary: `All sports, ${scope}${sinceText ? ` since ${sinceText}` : ""}: ${intText(all.wins)} won, ${intText(all.losses)} lost (${pctText(all.win_rate_pct)}), each settled against the line we posted before the game. ${NOT_PROFIT}${l30 ? ` Last 30 days: ${intText(l30.wins)} won, ${intText(l30.losses)} lost.` : ""} Every settled lean is public: ${url}.`,
    };
  },
};

// ── market_signals ───────────────────────────────────────────────────────────
// Signed-in only on the site (GET /api/line-move-signals answers 401 without a session; Free 1, Analyst 5, Pro 15,
// Elite all), so it is a member tool here too: an answer never shows more than the site shows (spec core rule).
const KIND: Record<string, "first_mover_moved" | "fast_move" | "us_books_behind"> = { A2: "first_mover_moved", A4: "fast_move", A6: "us_books_behind" };
const MARKET: Record<string, string> = { h2h: "moneyline", spreads: "spread", totals: "total" };
/** "the over 128.5" / "Duke Blue Devils +5.5" / "Duke Blue Devils to win". */
function sideText(label: string, market: string | null): string {
  if (/^(over|under)\b/i.test(label)) return `the ${label.replace(/^(Over|Under)/, (m) => m.toLowerCase())}`;
  return market === "moneyline" ? `${label} to win` : label;
}
const marketSignals: ToolDef = {
  name: "market_signals",
  title: "Market signals",
  description: "Use this when someone asks where the betting market is moving on today's games. Each signal is one of: the sportsbook whose odds usually move first rates a side higher than most US sportsbooks (first_mover_moved), the line is moving now, with its opening and current numbers (fast_move), or one US sportsbook has not caught up with the others (us_books_behind). How many show depends on the plan.",
  input: { sport: SPORT, game_id: GAME_ID.optional() },
  readOnly: true, anonymous: false,
  async run(args, ctx) {
    const tool = "market_signals";
    const res = await ctx.app.get("/api/line-move-signals");
    if (res.status === 404) return quiet({ available: false, url: pageUrl("/", tool), summary: "Market signals are switched off right now." });
    const gate = gateOf(res, tool, pageUrl("/", tool), "Market signals", ctx.who);
    if (gate) return gate;
    const league = leagueArg(args.sport);
    const id = gameIdArg(args.game_id);
    const rows: any[] = Array.isArray(res.body?.signals) ? res.body.signals : [];
    const picked = rows
      .filter((s) => KIND[String(s?.angle)])
      .filter((s) => sameLeague(s?.league, league) && (!id || String(s?.gameId) === id))
      .slice(0, 15);
    const signals = await Promise.all(picked.map(async (s) => {
      const kind = KIND[String(s.angle)];
      const market = MARKET[String(s.market)] ?? null;
      const side = sideText(name(s.sideLabel) ?? "one side", market);
      const t = { ...splitMatchup(s.matchup), league: name(s.league) };
      const best = oddsWithBook(s.bestPrice, s.bestBook);
      let sentence: string;
      if (kind === "first_mover_moved") {
        const raw = name(s.sideLabel) ?? "one side";
        const who = market === "total" ? sideText(raw, market) : raw;
        sentence = `The sportsbook whose odds usually move first gives ${who} a better chance${market === "moneyline" ? " to win" : market === "spread" ? " to cover" : ""} than most US sportsbooks do.`;
      }
      else if (kind === "us_books_behind") sentence = `One US sportsbook has not caught up with the others on ${side}.`;
      else {
        // Say what happened, in numbers (cold read #46): opening and current line for that market.
        let numbers = "";
        if (market === "spread" || market === "total") {
          const lm = await ctx.app.get(`/api/games/${encodeURIComponent(String(s.gameId))}/line-movement`);
          const d = describeLine(lm.status === 200 ? lm.body?.lineState : null, t);
          const one = market === "total" ? d.sentences.find((x) => x.startsWith("The total")) : d.spread ? d.sentences[0] : undefined;
          if (one) numbers = ` ${one}`;
        }
        sentence = `The ${market ?? "line"} is moving toward ${side}.${numbers}`;
      }
      return {
        game_id: String(s.gameId), league: t.league, away: t.away, home: t.home, start_et: etText(s.gameTime),
        kind, market, toward: side, sentence,
        ...(best ? { best_odds: best } : {}), seen_et: etText(res.body?.generatedAt), url: gameUrl(String(s.gameId), tool),
      };
    }));
    const more = res.body?.locked === true;
    const extra = more ? ` More signals show on higher plans: ${planLocked(tool, 2, pageUrl("/", tool), "").plans_url}` : "";
    // Below Pro (J TG 7592) the app keeps a price only at DraftKings / FanDuel: name the book, never "best".
    const proView = Number(res.body?.level) >= 2;
    const line = (x: typeof signals[number]) => `${matchup(x)}: ${x.sentence}${x.best_odds ? ` ${proView ? "Best odds" : "Odds"} on ${x.toward}: ${oddsAt(x.best_odds)}.` : ""}`;
    const url = signals.length ? signals[0].url : pageUrl("/", tool);
    if (!signals.length) return quiet({ signals, more_on_higher_plans: more, url, summary: "No market signals right now." });
    return {
      signals, more_on_higher_plans: more, url,
      summary: signals.slice(0, 3).map(line).join(" ") + (signals.length > 3 ? ` And ${signals.length - 3} more.` : "") + extra,
    };
  },
};

// ── game_odds ────────────────────────────────────────────────────────────────
// The game page's odds board (GET /api/games/:id/line-shop): signed out it shows two sportsbooks, Pro and Elite all
// of them; the main app cuts the board by plan, so a no-key caller sees exactly what a signed-out visitor sees.
type BookRow = {
  sportsbook: string; home_to_win_odds?: number; away_to_win_odds?: number; draw_to_win_odds?: number;
  home_spread?: string; home_spread_odds?: number; away_spread?: string; away_spread_odds?: number;
  total?: number; over_odds?: number; under_odds?: number;
};
function bookRow(b: any): BookRow | null {
  const sportsbook = bookTitle(b?.key) ?? bookTitle(b?.title);
  if (!sportsbook) return null; // a book we do not name: its odds are left out
  const o = (v: unknown) => oddsWithBook(v, sportsbook)?.odds;
  const r: BookRow = { sportsbook };
  const set = <K extends keyof BookRow>(k: K, v: BookRow[K] | undefined | null) => { if (v != null) r[k] = v; };
  set("home_to_win_odds", o(b.homeMoneyline)); set("away_to_win_odds", o(b.awayMoneyline)); set("draw_to_win_odds", o(b.drawMoneyline));
  if (typeof b.homeSpread === "number" && o(b.homeSpreadOdds) != null) { set("home_spread", lineText(b.homeSpread)); set("home_spread_odds", o(b.homeSpreadOdds)); }
  if (typeof b.awaySpread === "number" && o(b.awaySpreadOdds) != null) { set("away_spread", lineText(b.awaySpread)); set("away_spread_odds", o(b.awaySpreadOdds)); }
  if (typeof b.overUnder === "number" && (o(b.overOdds) != null || o(b.underOdds) != null)) { set("total", b.overUnder); set("over_odds", o(b.overOdds)); set("under_odds", o(b.underOdds)); }
  return Object.keys(r).length > 1 ? r : null;
}
const at = (v: number | undefined, book: string) => (v == null ? null : `${oddsText(v)} at ${book}`);
const joinAll = (xs: Array<string | null>) => xs.filter((x): x is string => !!x).join(", ");
const gameOdds: ToolDef = {
  name: "game_odds",
  title: "Game odds",
  description: "Use this when someone asks for the odds on one game: to win, the spread and the total, each with its sportsbook. Without a key it gives the two sportsbooks the game page shows to everyone; with a member key, as many as the member's plan shows. Needs a game_id from todays_games.",
  input: { game_id: GAME_ID },
  readOnly: true, anonymous: true,
  async run(args, ctx) {
    const tool = "game_odds";
    const id = gameIdArg(args.game_id);
    if (!id) return noSuchGame(tool);
    const url = gameUrl(id, tool);
    const g = await findGame(ctx, id);
    if (g && (g.status !== "scheduled" || (g.game_time && hasStarted(g.game_time, ctx.now)))) {
      return { game_id: id, league: g.league, away: g.away, home: g.home, start_et: g.start_et, started: true, url, summary: `${matchup(g)}: the game has started, so the odds are closed.` };
    }
    const res = await ctx.app.get(`/api/games/${encodeURIComponent(id)}/line-shop`);
    const gate = gateOf(res, tool, url, "This game's odds", ctx.who);
    if (gate) return gate;
    const b = res.body ?? {};
    const teams = { away: g?.away ?? name(b.awayTeam), home: g?.home ?? name(b.homeTeam) };
    const books: BookRow[] = (Array.isArray(b.bookmakers) ? b.bookmakers : []).map(bookRow).filter((x: BookRow | null): x is BookRow => !!x).slice(0, 12);
    const head = { game_id: id, league: g?.league ?? null, away: teams.away, home: teams.home, start_et: g?.start_et ?? null };
    const when = g?.start_et ? ` (${g.start_et})` : "";
    if (!books.length) return { ...head, sportsbooks: [], url, summary: `${matchup(teams)}${when}: no sportsbook has odds on this game right now.` };
    const home = teams.home ?? "the home side", away = teams.away ?? "the away side";
    const parts: string[] = [];
    const side = (who: string, pick: (r: BookRow) => number | undefined) => {
      const list = joinAll(books.map((r) => at(pick(r), r.sportsbook)));
      return list ? `${who} ${list}` : null;
    };
    const win = [side(home, (r) => r.home_to_win_odds), side(away, (r) => r.away_to_win_odds), side("the draw", (r) => r.draw_to_win_odds)]
      .filter((x): x is string => !!x);
    if (win.length) parts.push(`To win: ${win.join("; ")}.`);
    const spread = books.filter((r) => r.home_spread && r.home_spread_odds != null)
      .map((r) => `${home} ${r.home_spread} (${at(r.home_spread_odds, r.sportsbook)})${r.away_spread && r.away_spread_odds != null ? `, ${away} ${r.away_spread} (${at(r.away_spread_odds, r.sportsbook)})` : ""}`);
    if (spread.length) parts.push(`Spread: ${spread.join("; ")}.`);
    const total = books.filter((r) => r.total != null)
      .map((r) => joinAll([r.over_odds != null ? `over ${r.total} (${at(r.over_odds, r.sportsbook)})` : null, r.under_odds != null ? `under ${r.total} (${at(r.under_odds, r.sportsbook)})` : null]));
    if (total.length) parts.push(`Total: ${total.join("; ")}.`);
    const limited = b.limited === true;
    const seen = etText(b.fetchedAt);
    let summary = `${matchup(teams)}${when}. ${parts.join(" ")}`;
    if (seen) summary += ` Seen ${seen}.`;
    if (limited) summary += ctx.who.anon
      ? ` These are the ${books.length} sportsbooks the game page shows to everyone; the Pro plan compares every sportsbook we follow.`
      : ` These are the ${books.length} sportsbooks your plan shows; the Pro plan compares every sportsbook we follow.`;
    return {
      ...head, sportsbooks: books, seen_et: seen,
      ...(limited ? { more_sportsbooks_with: "Pro", plans_url: plansUrl(tool) } : {}),
      url, summary,
    };
  },
};

// ── game_injuries ────────────────────────────────────────────────────────────
// The game page's injury list (GET /api/games/:id/injuries, open to everyone). Names, positions, status and the
// injury: no news text, no source. Pro keys also get a plain effect level; Elite keys the points of win chance.
const STATUS_WORDS: Record<string, string> = {
  out: "out", doubtful: "doubtful", questionable: "questionable", probable: "probable", "day-to-day": "day-to-day",
  ir: "on injured reserve", pup: "out (physically unable to perform list)",
};
function injuredOut(p: any) {
  const status = STATUS_WORDS[String(p?.status ?? "").toLowerCase()];
  const player = name(p?.name);
  if (!status || !player || cleanSentence(player) == null) return null;
  const injury = cleanSentence(p?.injuryType, 40);
  // The official report lists some players with no position ("?"): leave it out rather than print "(?)".
  const position = name(p?.position);
  // J TG 7614/7620 (12-23): the app sends `impactLevel` to Pro and up and `winChancePts` to Elite only; below Pro neither
  // field exists, so nothing of the injury model's reaches a lower plan's answer.
  const level = IMPACT_LEVEL_SAY[String(p?.impactLevel ?? "")];
  const pts = Number(p?.winChancePts);
  return {
    player, ...(position && /[a-z]/i.test(position) ? { position } : {}), status, ...(injury ? { injury } : {}),
    ...(level ? { effect_on_game: level } : {}), ...(level && p?.winChancePts != null && Number.isFinite(pts) && pts > 0 ? { win_chance_points: pts } : {}),
  };
}
const IMPACT_LEVEL_SAY: Record<string, string> = { Big: "big", Some: "some", Small: "small" };
/** 2026-12-23: a Claude answer flagged Peyton Watson under Cleveland "as a mistake" (a real trade: ESPN's roster lists
 *  him with the Cavaliers). Said once so a model does not "correct" a current roster from older knowledge. */
export const ROSTER_NOTE = "Players are listed with the team they play for now (current rosters and the latest injury report), so a recently traded player appears with his new team.";
const sameTeam = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();
type Injured = NonNullable<ReturnType<typeof injuredOut>>;
export interface InjuryList { team: string | null; players: Injured[] }
/** Pure: the two lists of GET /api/games/:id/injuries. Each list goes with the team the report names on it: a payload
 *  with home and away the other way round from the game is swapped back. */
export function injuryLists(b: any, g: { away: string | null; home: string | null } | null): { away: InjuryList; home: InjuryList } {
  const team = (t: any): InjuryList => ({
    team: name(t?.team),
    players: (Array.isArray(t?.players) ? t.players : []).map(injuredOut).filter((x: Injured | null): x is Injured => !!x).slice(0, 15),
  });
  const away = team(b?.away), home = team(b?.home);
  if (g && sameTeam(away.team, g.home) && sameTeam(home.team, g.away)) return { away: home, home: away };
  return { away, home };
}
const gameInjuries: ToolDef = {
  name: "game_injuries",
  title: "Game injuries",
  description: "Use this when someone asks who is injured or out for one game. Returns each team's injured players with position, status (out, doubtful, questionable…) and the injury, as listed on the game page. Needs a game_id from todays_games.",
  input: { game_id: GAME_ID },
  readOnly: true, anonymous: true,
  async run(args, ctx) {
    const tool = "game_injuries";
    const id = gameIdArg(args.game_id);
    if (!id) return noSuchGame(tool);
    const url = gameUrl(id, tool);
    const res = await ctx.app.get(`/api/games/${encodeURIComponent(id)}/injuries`);
    const gate = gateOf(res, tool, url, "This game's injury list", ctx.who);
    if (gate) return gate;
    const g = await findGame(ctx, id);
    const { away, home } = injuryLists(res.body ?? {}, g);
    const teams = { away: g?.away ?? away.team, home: g?.home ?? home.team };
    const line = (t: InjuryList, fallback: string | null) => {
      const who = t.team ?? fallback ?? "One team";
      if (!t.players.length) return `${who}: nobody listed.`;
      return `${who}: ${t.players.map((p) => `${p.player}${p.position ? ` (${p.position})` : ""} ${p.status}${p.injury ? `, ${p.injury.toLowerCase()}` : ""}${p.effect_on_game ? ` (effect on the game: ${p.effect_on_game}${p.win_chance_points != null ? `, about ${p.win_chance_points} points of win chance` : ""})` : ""}`).join("; ")}.`;
    };
    const when = g?.start_et ? ` (${g.start_et})` : "";
    return {
      game_id: id, league: g?.league ?? null, away: teams.away, home: teams.home, start_et: g?.start_et ?? null,
      away_injuries: away.players, home_injuries: home.players, roster_note: ROSTER_NOTE, url,
      summary: `Injuries for ${matchup(teams)}${when}. ${line(away, teams.away)} ${line(home, teams.home)} ${ROSTER_NOTE}`,
    };
  },
};

// ── game_score ───────────────────────────────────────────────────────────────
// The game page's header (GET /api/games/:id, open to everyone): teams, start, state and the score. Nothing else
// from that answer is read.
const gameScore: ToolDef = {
  name: "game_score",
  title: "Game score",
  description: "Use this when someone asks the score of one game, whether it has started or how it finished. Returns the teams, the start time (US Eastern), whether it is scheduled, under way or final, and the score. Needs a game_id from todays_games or results.",
  input: { game_id: GAME_ID },
  readOnly: true, anonymous: true,
  async run(args, ctx) {
    const tool = "game_score";
    const id = gameIdArg(args.game_id);
    if (!id) return noSuchGame(tool);
    const url = gameUrl(id, tool);
    const res = await ctx.app.get(`/api/games/${encodeURIComponent(id)}`);
    const gate = gateOf(res, tool, url, "This game", ctx.who);
    if (gate) return gate;
    const row = res.body?.game;
    if (!row || typeof row !== "object") return noSuchGame(tool);
    const g = gameFromRow({ ...row, id }, ctx.now);
    const scored = g.away_score != null && g.home_score != null && g.status !== "scheduled";
    const score = scored ? `${g.away} ${g.away_score}, ${g.home} ${g.home_score}` : null;
    let summary: string;
    if (g.status === "final") summary = score ? `Final: ${score}.` : `${matchup(g)} has finished; the final score is not in yet.`;
    else if (g.status === "live") summary = score ? `${matchup(g)} is under way: ${score}.` : `${matchup(g)} is under way; no score yet.`;
    else summary = `${matchup(g)} has not started${g.start_et ? `: it starts ${g.start_et}` : ""}.`;
    return {
      game_id: id, league: g.league, away: g.away, home: g.home, start_et: g.start_et, status: g.status,
      ...(scored ? { score: { away: g.away_score, home: g.home_score } } : {}),
      url, summary,
    };
  },
};

export const PUBLIC_TOOLS: ToolDef[] = [todaysGames, leanOfTheDay, lineMoves, results, trackRecord, gameOdds, gameInjuries, gameScore, marketSignals];
export { SITE };
