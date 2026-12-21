import type { ZodRawShape } from "zod";
import type { AppAnswer, MainApp } from "../main-app";
import {
  closingLine, etText, gameUrl, hasStarted, name, pageUrl, pctText, pictureLine, planName, plansUrl, proLine, type Who,
} from "../wording";

export interface ToolCtx { app: MainApp; who: Who; now: number; client?: string | null }
export type Answer = Record<string, unknown> & { summary: string; url: string };

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  input: ZodRawShape;
  /** false only for open_breakdown (it spends one of today's opens). */
  readOnly: boolean;
  /** Anonymous tools work without a key; every other tool needs a member key. */
  anonymous: boolean;
  /** No sign-in / plan sentence at the end (track_record, results: the record speaks for itself). */
  noClosingLine?: boolean;
  run(args: Record<string, any>, ctx: ToolCtx): Promise<Answer>;
}

// ── Standard answers ─────────────────────────────────────────────────────────

/** ChatGPT has no key field (only OAuth or no sign-in), so member tools cannot work there yet. */
export const isChatGpt = (client: string | null | undefined): boolean => /openai|chatgpt/i.test(String(client ?? ""));

/** A member tool called without a key. */
export function accountNeeded(tool: string, what: string, client?: string | null): Answer {
  const base = {
    locked: true,
    opens_with: "an EducatedBets account",
    plans_url: plansUrl(tool),
    key_page: pageUrl("/#/connect", tool),
    url: plansUrl(tool),
  };
  if (isChatGpt(client)) {
    return { ...base, summary: `${what} needs an EducatedBets account. Member tools are not available in ChatGPT yet; they work in Claude and in apps that can sign in or take a key.` };
  }
  return {
    ...base,
    summary: `${what} needs an EducatedBets account. Connect your account when this app asks you to sign in, or add a member key (Profile, then Connect an assistant).`,
  };
}

/** "opens on the Pro plan and on Elite" / "opens on the Elite plan". */
export function opensOn(level: unknown): string {
  const plan = planName(Number(level) || 2);
  if (plan === "Elite") return "the Elite plan";
  if (plan === "Pro") return "the Pro plan and on Elite";
  return `the ${plan} plan and every plan above it`;
}

/** A plan lock: names the plan that opens it and links to the plans page. Never the side, never the server's text. */
export function planLocked(tool: string, requiredLevel: unknown, url: string, what: string, extra: Record<string, unknown> = {}): Answer {
  const plan = planName(Number(requiredLevel) || 2);
  return {
    locked: true,
    opens_with: plan,
    plans_url: plansUrl(tool),
    ...extra,
    url,
    summary: `${what} is in EducatedBets ${plan}: ${plansUrl(tool)}`,
  };
}

/** Below Pro, a game that is not opened yet: open_breakdown opens it (one of today's opens), or Pro shows every game. */
export function openLocked(tool: string, url: string, what: string, extra: Record<string, unknown> = {}): Answer {
  return {
    locked: true,
    opens_with: "Pro",
    how_to_open: "open_breakdown",
    plans_url: plansUrl(tool),
    ...extra,
    url,
    summary: `${proLine(tool)}. On your plan, open_breakdown opens this game (it uses one of today's opens).`,
  };
}

// ── Quiet answers: no sign-in / plan sentence (an account would not show more of what was asked) ─────────────
const QUIET = new WeakSet<object>();
export function quiet<T extends Answer>(a: T): T { QUIET.add(a); return a; }

/** A game_id that is not a game: a plain sentence, the home page (never a broken game link), no sign-up line. */
export function noSuchGame(tool: string): Answer {
  return quiet({ available: false, url: pageUrl("/", tool), summary: "No game has that game_id. Get one from todays_games." });
}

// ── Sports ───────────────────────────────────────────────────────────────────
export const COVERED_TEXT = "NFL, NBA, NHL, MLB, college football (NCAAF), college basketball (NCAAB), soccer and UFC";
const KNOWN_LEAGUES = new Set(["NFL", "NBA", "NHL", "MLB", "NCAAF", "NCAAB", "WNBA", "UFC", "MMA", "CFB", "CBB"]);
/** A sport filter we do not cover: a plain sentence with the real list, no sign-up line. Null when it is fine. */
export function unknownSport(league: string | null, tool: string): Answer | null {
  if (!league || KNOWN_LEAGUES.has(league) || isSoccer(league)) return null;
  return quiet({ available: false, url: pageUrl("/", tool), summary: `We do not cover that sport. We cover ${COVERED_TEXT}.` });
}

/** What a line is counted in: runs (MLB), goals (NHL, soccer), points (everything else). */
export function unitOf(league: unknown, sportKey?: unknown): { one: string; many: string } {
  const l = String(league ?? "").toUpperCase(), k = String(sportKey ?? "");
  if (l === "MLB" || k.startsWith("baseball")) return { one: "run", many: "runs" };
  if (l === "NHL" || k.startsWith("icehockey") || isSoccer(league, sportKey)) return { one: "goal", many: "goals" };
  return { one: "point", many: "points" };
}
export const amountText = (n: number, league: unknown, sportKey?: unknown): string => {
  const u = unitOf(league, sportKey);
  return `${Math.abs(n)} ${Math.abs(n) === 1 ? u.one : u.many}`;
};

/** "We give the Boston Bruins a 60.4% chance to win." (cold read #37: never "our number"). */
export function chanceSentence(side: string | null, market: string | null, pct: number | null): string {
  if (pct == null || !side) return "";
  const s = /^(over|under)\b/i.test(side) ? `the ${side.replace(/^(Over|Under)/, (m) => m.toLowerCase())}` : /^the\s/i.test(side) ? side : `the ${side}`;
  const tail = market === "moneyline" ? " to win" : market === "spread" ? " to cover" : "";
  return `We give ${s} a ${pctText(pct)} chance${tail}.`;
}

export function notAvailable(tool: string, url: string, what: string): Answer {
  return { available: false, url, summary: `${what} is not available yet.` };
}

export function unavailableNow(url: string): Answer {
  return { available: false, url, summary: "This is not available right now. Please try again in a minute." };
}

/**
 * Maps the main app's gate answers. Returns an Answer for 401/403/429/5xx, or null when the answer is usable.
 * A 403 with requiredLevel is a plan lock; quotaExceeded is the daily open limit.
 */
export function gateOf(res: AppAnswer, tool: string, url: string, what: string, who: Who): Answer | null {
  if (res.status >= 200 && res.status < 300) return null;
  if (res.status === 401) return who.anon ? accountNeeded(tool, what) : quiet({
    locked: true, url, summary: "This key was not accepted. It may have been removed: make a new one on educatedbets.net (Profile, then Connect an assistant).",
  });
  if (res.status === 403 && res.body && typeof res.body === "object") {
    const rl = (res.body as { requiredLevel?: unknown }).requiredLevel;
    if (rl != null) return planLocked(tool, rl, url, what);
  }
  if (res.status === 404) return /\/game\//.test(url) ? noSuchGame(tool) : quiet({ available: false, url: pageUrl("/", tool), summary: `${what} was not found.` });
  if (res.status === 429) return { available: false, url, summary: "Too many requests in a short time. Please wait a minute." };
  return unavailableNow(url);
}

// ── Games ────────────────────────────────────────────────────────────────────

export interface GameInfo {
  game_id: string; league: string | null; sport_key: string | null; away: string | null; home: string | null;
  game_time: string | null; start_et: string | null; status: "scheduled" | "live" | "final";
  away_score: number | null; home_score: number | null;
  spread: number | null; total: number | null; home_moneyline: number | null; away_moneyline: number | null;
}

const numOr = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function statusOf(g: Record<string, any>, now: number): GameInfo["status"] {
  const s = String(g.status ?? "").toLowerCase();
  if (g.isCompleted === true || /final|complete|closed|post/.test(s)) return "final";
  if (g.isLive === true || /live|progress|in_play/.test(s)) return "live";
  return hasStarted(g.gameTime, now) ? "live" : "scheduled";
}

export function gameFromRow(g: Record<string, any>, now: number): GameInfo {
  return {
    game_id: String(g.id ?? g.gameId ?? g.game_id),
    league: name(g.league), sport_key: typeof g.sportKey === "string" ? g.sportKey : null,
    away: name(g.awayTeam ?? g.a), home: name(g.homeTeam ?? g.h),
    game_time: typeof (g.gameTime ?? g.game_time) === "string" ? (g.gameTime ?? g.game_time) : null,
    start_et: etText(g.gameTime ?? g.game_time),
    status: statusOf(g, now),
    away_score: numOr(g.awayScore), home_score: numOr(g.homeScore),
    spread: numOr(g.spread), total: numOr(g.overUnder),
    home_moneyline: numOr(g.homeMoneyline), away_moneyline: numOr(g.awayMoneyline),
  };
}

/** One game's schedule facts, from the public schedule (today, then tomorrow), then the member board. */
export async function findGame(ctx: ToolCtx, gameId: string): Promise<GameInfo | null> {
  const today = await ctx.app.get("/api/games/today", { league: "ALL" });
  if (Array.isArray(today.body)) {
    const g = today.body.find((x: any) => String(x?.id) === gameId);
    if (g) return gameFromRow(g, ctx.now);
  }
  const tm = await ctx.app.get("/api/games/tomorrow");
  const tg = tm.body && Array.isArray(tm.body.games) ? tm.body.games.find((x: any) => String(x?.id) === gameId) : null;
  if (tg) return gameFromRow(tg, ctx.now);
  if (!ctx.who.anon) {
    const dash = await ctx.app.get("/api/cc/dashboard");
    const dg = dash.body && Array.isArray(dash.body.gamesDb) ? dash.body.gamesDb.find((x: any) => String(x?.game_id) === gameId) : null;
    if (dg) return gameFromRow({ ...dg, gameTime: dg.game_time }, ctx.now);
  }
  return null;
}

export const matchup = (g: { away: string | null; home: string | null }): string =>
  g.away && g.home ? `${g.away} at ${g.home}` : g.home ?? g.away ?? "this game";

/** `"Away @ Home"` / `"Away at Home"` → teams. */
export function splitMatchup(m: unknown): { away: string | null; home: string | null } {
  const s = name(m) ?? "";
  const parts = s.split(/\s+(?:@|at|vs\.?)\s+/i);
  return parts.length === 2 ? { away: parts[0], home: parts[1] } : { away: null, home: s || null };
}

export const gameIdArg = (v: unknown): string | null =>
  typeof v === "string" && /^[\w:.-]{4,80}$/.test(v) ? v : null;

/**
 * The sign-in / plan sentence, ONCE per answer (cold read #6/#7): in `next_step` only, never also in the summary;
 * not when the answer already carries it (a lock, or a tool's own next_step); never on an empty or failed answer.
 */
export function finish(a: Answer, who: Who, tool: string): Answer {
  if (QUIET.has(a) || a.available === false || a.next_step) return a;
  const close = closingLine(who, tool);
  if (!close) return a;
  if (/\/(signup|pricing)\?/.test(a.summary)) return a;
  return { ...a, next_step: close };
}

export { gameUrl };

const GAME_PATH = /\/game\/([\w%.:-]{4,160})(?:[?#]|$)/;
/**
 * Every answer about one game ends with "See this game's picture: <game page>" (traffic route 2, 12-19): the
 * assistant can repeat our numbers but cannot show the picture, so the line gives a reason to follow the link. The
 * game comes from the answer's own game_id or its game-page url; a failed answer (no such game) gets no line.
 */
export function withPicture(a: Answer, tool: string): Answer {
  if (a.available === false) return a;
  let id = typeof a.game_id === "string" ? gameIdArg(a.game_id) : null;
  if (!id) {
    const m = GAME_PATH.exec(String(a.url ?? ""));
    if (m) { try { id = gameIdArg(decodeURIComponent(m[1])); } catch { id = null; } }
  }
  if (!id) return a;
  const { game_picture: _old, ...rest } = a;
  return { ...rest, game_picture: pictureLine(id, tool) } as Answer;
}

/** League filter: the site's league codes, upper-case ("NBA", "NHL", "EPL"…). */
export const leagueArg = (v: unknown): string | null =>
  typeof v === "string" && /^[A-Za-z0-9_ -]{2,24}$/.test(v) ? v.trim().toUpperCase() : null;
const SOCCER_LEAGUES = new Set(["EPL", "LA LIGA", "LALIGA", "SERIE A", "BUNDESLIGA", "LIGUE 1", "MLS", "UCL", "UEL", "UECL",
  "WORLD CUP", "WC", "EREDIVISIE", "LIGA MX", "SOCCER", "FA CUP", "CHAMPIONSHIP"]);
export const isSoccer = (league: unknown, sportKey?: unknown): boolean =>
  SOCCER_LEAGUES.has(String(league ?? "").toUpperCase()) || String(sportKey ?? "").startsWith("soccer");
export const sameLeague = (a: unknown, b: string | null, sportKey?: unknown): boolean =>
  !b || String(a ?? "").toUpperCase() === b || (b === "SOCCER" && isSoccer(a, sportKey));
