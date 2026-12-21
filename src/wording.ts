/**
 * Wording rules for every MCP answer (spec "Wording (tests enforce)").
 * - "odds", never "price"; every odds number carries its sportsbook; an opener with no book is "the first odds we saw".
 * - Never "ATS", "sharp", "steam", "picks", a "free" lean, or a run count ("simulated N times").
 * - Percentages to one decimal. No bets/money shares. Plain text only: no links except ours.
 */

export const SITE = (process.env.MCP_SITE_URL || "https://educatedbets.net").replace(/\/+$/, "");

// ── Plans ────────────────────────────────────────────────────────────────────
/** Plan NAMES by level (names only: which plan a feature needs always comes from the main app's answer). */
export const PLAN_NAME: Record<number, string> = { 0: "Free", 1: "Analyst", 2: "Pro", 3: "Elite" };
export const planName = (level: number | null | undefined): string => PLAN_NAME[Math.max(0, Math.min(3, Number(level) || 0))];

export interface Who { anon: boolean; level: number; trial: boolean; keyId: number | null; uid: number | null }
export const ANON: Who = { anon: true, level: 0, trial: false, keyId: null, uid: null };

export function memberPlanLabel(who: Who): string {
  if (who.anon) return "not signed in";
  if (who.level === 1 && who.trial) return "14-day trial";
  return planName(who.level);
}
export const isPaying = (who: Who): boolean => !who.anon && who.level >= 1 && !who.trial;

// ── Links (ours only, utm_source=mcp) ────────────────────────────────────────
function withUtm(path: string, tool: string): string {
  const [p, hash] = path.split("#", 2);
  const sep = p.includes("?") ? "&" : "?";
  return `${SITE}${p}${sep}utm_source=mcp&utm_medium=mcp&utm_campaign=${encodeURIComponent(tool)}${hash !== undefined ? `#${hash}` : ""}`;
}
export const gameUrl = (gameId: string, tool: string) => withUtm(`/game/${encodeURIComponent(gameId)}`, tool);
export const pageUrl = (path: string, tool: string) => withUtm(path, tool);
export const plansUrl = (tool: string) => withUtm("/pricing", tool);
export const signupUrl = (tool: string) => withUtm("/signup", tool);

/**
 * Which app is calling, as a short safe slug for utm_source and the usage counter (traffic route 2, 12-19). From the
 * MCP initialize clientInfo.name when we saw it, else the user-agent. Internal only: never shown in an answer.
 */
export const CLIENT_SLUGS = ["claude", "chatgpt", "cursor", "vscode", "windsurf", "gemini", "perplexity", "telegram", "other"] as const;
export type ClientSlug = typeof CLIENT_SLUGS[number];
export function clientSlug(raw: unknown): ClientSlug | null {
  const s = typeof raw === "string" ? raw.toLowerCase() : "";
  if (!s.trim()) return null;
  if (/claude|anthropic/.test(s)) return "claude";
  if (/chatgpt|openai/.test(s)) return "chatgpt";
  if (/cursor/.test(s)) return "cursor";
  if (/vscode|vs ?code|visual studio code|copilot/.test(s)) return "vscode";
  if (/windsurf|codeium/.test(s)) return "windsurf";
  if (/gemini/.test(s)) return "gemini";
  if (/perplexity/.test(s)) return "perplexity";
  if (/telegram/.test(s)) return "telegram";
  return null;
}
export const isClientSlug = (v: unknown): v is ClientSlug => typeof v === "string" && (CLIENT_SLUGS as readonly string[]).includes(v);

/**
 * Tags every link in an answer with the calling app: tools build links with the `utm_source=mcp` placeholder (so a
 * cached no-key answer is the same for every app), and this swaps in the app's slug just before the answer goes out.
 * Result: utm_source=<app>&utm_medium=mcp&utm_campaign=<tool>.
 */
export function tagLinks<T>(answer: T, slug: string | null | undefined): T {
  const s = isClientSlug(slug) ? slug : "other";
  const text = JSON.stringify(answer);
  const site = SITE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(${site}/[^"\\s]*?[?&])utm_source=mcp&utm_medium=mcp`, "g");
  return JSON.parse(text.replace(re, `$1utm_source=${s}&utm_medium=mcp`)) as T;
}

/** The closing line on every answer about one game (traffic route 2): the game page shows the game's own picture. */
export const pictureLine = (gameId: string, tool: string): string => `See this game's picture: ${gameUrl(gameId, tool)}`;

/**
 * No closing sales line on answers (2026-12-21, for the Claude Connectors Directory). The full free answer goes
 * out as it is; the one plain plans line appears only where paid data was asked for (the locks in tools/common.ts).
 */
export function closingLine(_who: Who, _tool: string): string | null {
  return null;
}

/** The one plain line when paid data is asked for. */
export const proLine = (tool: string): string => `Our lean and full breakdown for this game are in EducatedBets Pro: ${plansUrl(tool)}`;

/** Every tool description and the server instructions carry this (21+, not 18+). */
export const DISCLOSURE = "Research, not advice. 21+, bet responsibly.";

// ── Numbers ──────────────────────────────────────────────────────────────────
/** One decimal, as on the site. Accepts 0–1 probabilities (`fromProb`) or 0–100 percentages. */
export function pct1(v: unknown, fromProb = false): number | null {
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  const p = fromProb ? n * 100 : n;
  return Math.round(p * 10) / 10;
}
export const pctText = (p: number | null): string => (p == null ? "" : `${p.toFixed(1)}%`);

export function americanOdds(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n) || Math.abs(n) < 100 || Math.abs(n) > 100000) return null;
  return Math.round(n);
}
export const oddsText = (o: number): string => (o > 0 ? `+${o}` : `${o}`);

export function lineText(v: unknown): string | null {
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  return n > 0 ? `+${n}` : `${n}`;
}

// ── Sportsbooks ──────────────────────────────────────────────────────────────
/** US sportsbooks we name. Anything else (offshore books, exchanges, reference books) is never named, and its odds
 * are left out, because an odds number must always carry its sportsbook. */
export const BOOK_TITLES: Record<string, string> = {
  draftkings: "DraftKings", fanduel: "FanDuel", betmgm: "BetMGM", williamhill_us: "Caesars", caesars: "Caesars",
  espnbet: "theScore Bet", thescorebet: "theScore Bet", betrivers: "BetRivers", hardrockbet: "Hard Rock",
  fanatics: "Fanatics", betparx: "BetPARX", ballybet: "Bally Bet", pointsbetus: "PointsBet", pointsbet: "PointsBet",
  unibet_us: "Unibet", fliff: "Fliff", espn_bet: "theScore Bet",
};
const TITLE_SET = new Map(Object.values(BOOK_TITLES).map((t) => [t.toLowerCase().replace(/[^a-z]/g, ""), t]));

export function bookTitle(v: unknown): string | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const k = v.trim().toLowerCase();
  if (BOOK_TITLES[k]) return BOOK_TITLES[k];
  return TITLE_SET.get(k.replace(/[^a-z]/g, "")) ?? null;
}

export interface OddsOut { odds: number; sportsbook: string }
/** Odds + sportsbook, or null when either is missing (an odds number never goes out without its sportsbook). */
export function oddsWithBook(odds: unknown, book: unknown): OddsOut | null {
  const o = americanOdds(odds);
  const b = bookTitle(book);
  return o != null && b ? { odds: o, sportsbook: b } : null;
}
export const oddsAt = (x: OddsOut | null): string => (x ? `${oddsText(x.odds)} at ${x.sportsbook}` : "");

// ── Time ─────────────────────────────────────────────────────────────────────
export function etText(iso: unknown): string | null {
  if (typeof iso !== "string" && !(iso instanceof Date)) return null;
  const d = new Date(iso as string);
  if (!Number.isFinite(d.getTime())) return null;
  return d.toLocaleString("en-US", {
    timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  }) + " ET";
}
/** "Sat, Dec 19" (US Eastern). */
export function etDayText(v: unknown): string | null {
  const d = v instanceof Date ? v : new Date(typeof v === "number" ? v : String(v ?? ""));
  if (!Number.isFinite(d.getTime())) return null;
  return d.toLocaleDateString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric" });
}
/** "8:00 PM ET". */
export function etTimeText(v: unknown): string | null {
  const d = new Date(typeof v === "number" ? v : String(v ?? ""));
  if (!Number.isFinite(d.getTime())) return null;
  return d.toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }) + " ET";
}
/** The hour (0-23) in US Eastern. */
export function etHour(ms: number): number {
  return Number(new Date(ms).toLocaleString("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" })) % 24;
}
/** 4154 → "4,154". */
export const intText = (n: number): string => n.toLocaleString("en-US");
export function etDate(d = new Date()): string {
  return d.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}
export function hasStarted(gameTime: unknown, now = Date.now()): boolean {
  const t = new Date(String(gameTime ?? "")).getTime();
  return Number.isFinite(t) && t <= now;
}

// ── Text clean-up ────────────────────────────────────────────────────────────
/** Words that never appear in an answer, a field name or a tool description. */
export const BANNED: Array<{ re: RegExp; why: string }> = [
  { re: /\bprice[sd]?\b|\bpricing\b/i, why: "say odds, not price" },
  { re: /\bATS\b/, why: "say against the spread" },
  { re: /sharp/i, why: "no 'sharp'" },
  { re: /\bsteam/i, why: "no 'steam'" },
  { re: /\bpicks?\b/i, why: "leans, not picks" },
  { re: /\bfree\s+(lean|game|breakdown)/i, why: "never a free lean" },
  { re: /\b(simulat\w*|played|ran|run)\s+[\d,.]+\s*(k\s+)?times\b/i, why: "no run counts" },
  { re: /\b\d[\d,]*\s+simulations\b/i, why: "no run counts" },
  { re: /\bpinnacle\b|\bbetfair\b|\bcircasports\b|\bbookmaker\.eu\b|\bodds api\b|\bthe-odds-api\b|\bespn\b|\brotowire\b|\bmoneypuck\b|\bstatcast\b|\bdeepseek\b|\banthropic\b|\bxgboost\b|\bkelly\b/i, why: "no provider or method names" },
  { re: /\b(bets?|tickets?|money|handle)\s*(%|percent|share)|\b\d+(\.\d+)?%\s+of\s+(the\s+)?(bets|money|tickets|handle)\b/i, why: "no bets/money shares" },
  { re: /\bsplits?\b/i, why: "no splits" },
];

export function bannedIn(text: string): string[] {
  return BANNED.filter((b) => b.re.test(text)).map((b) => b.why);
}

/** Rewrites what can be rewritten ("price" → "odds") and drops what can't (a sentence that still breaks a rule). */
export function cleanSentence(raw: unknown, max = 300): string | null {
  if (typeof raw !== "string") return null;
  let s = raw
    .replace(/<[^>]*>/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    // "price" as a noun becomes "odds" (with the verb fixed); any other use (a verb: "books price X") is left in, so
    // the sentence is dropped below rather than rewritten into bad English.
    .replace(/\bprice (is|was)\b/gi, (_m, v: string) => `odds ${v.toLowerCase() === "is" ? "are" : "were"}`)
    .replace(/\b(the|its|their|this|that|best|posted|opening|closing|current) prices?\b/gi, (_m, w: string) => `${w} odds`)
    .replace(/\b(\w+'s?) price\b/gi, (_m, w: string) => `${w} odds`)
    .replace(/\bprices\b/gi, "odds")
    .replace(/\bATS\b/g, "against the spread")
    .replace(/\bpicks\b/gi, "leans").replace(/\bpick\b/gi, "lean")
    .replace(/\s+/g, " ").trim();
  if (!s) return null;
  if (bannedIn(s).length) return null;
  if (s.length > max) s = s.slice(0, max - 1).replace(/\s+\S*$/, "") + "…";
  return s;
}
export const cleanList = (xs: unknown, maxItems = 6): string[] =>
  (Array.isArray(xs) ? xs : []).map((x) => cleanSentence(x)).filter((x): x is string => !!x).slice(0, maxItems);

/** A short name ("Minnesota Wild" stays; never more than 80 chars, plain text). */
export function name(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, 80);
  return s || null;
}
