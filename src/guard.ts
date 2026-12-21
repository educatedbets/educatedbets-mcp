/**
 * Last line of defence on every answer (after each tool's own allow-list serializer):
 *  - any string that still breaks a wording rule is rewritten or dropped;
 *  - any *_pct number is rounded to one decimal;
 *  - an odds number with no sportsbook beside it is removed;
 *  - no key name carries a banned word.
 * `violations()` reports what the guard would have to fix; tests require it to be empty for every tool's answer.
 */
import { bannedIn, cleanSentence } from "./wording";

const ODDS_KEY = /odds|moneyline/i;
const LINK_OK = /^https:\/\/(www\.)?educatedbets\.net\//;
const OPENER_NO_BOOK = "the first odds we saw";

function isOddsNumberKey(k: string, v: unknown): boolean {
  return ODDS_KEY.test(k) && typeof v === "number";
}

/** An object holding an odds number must name its sportsbook (or be the opener with no book). */
function hasBook(o: Record<string, unknown>): boolean {
  return typeof o.sportsbook === "string" && o.sportsbook.length > 0;
}

/** Summaries never say "moneyline" (designer cold read 12-19): "X moneyline" reads "X to win". */
export function summaryWords(s: string): string {
  return s.replace(/\s*\(moneyline\)/gi, "").replace(/\s+(?:moneyline|ML)\b(?!\s+odds)/g, " to win").replace(/\bmoneyline odds\b/gi, "odds to win").replace(/\bmoneyline\b/gi, "to-win");
}

export function violations(v: unknown, path = "$"): string[] {
  const out: string[] = [];
  const walk = (x: unknown, p: string, parent: Record<string, unknown> | null): void => {
    if (typeof x === "string") {
      if (/^https?:\/\//.test(x)) { if (!LINK_OK.test(x)) out.push(`${p}: outside link`); return; }
      for (const why of bannedIn(x.replace(/https:\/\/educatedbets\.net\/\S*/g, ""))) out.push(`${p}: ${why}: "${x.slice(0, 80)}"`);
      if (/\.(summary|next_step)$/.test(p) && /\bmoneyline\b/i.test(x)) out.push(`${p}: "moneyline" in a summary`);
      // a sentence with American odds must say where: "-139 at BetRivers"
      const odds = x.match(/(?:^|[\s(])[+-]\d{3,5}\b(?!\s*(?:at|\())/g);
      if (odds && !x.includes(OPENER_NO_BOOK) && /odds/i.test(x)) out.push(`${p}: odds without a sportsbook: "${x.slice(0, 80)}"`);
      return;
    }
    if (typeof x === "number") {
      const key = p.split(".").pop() ?? "";
      if (/_pct$/.test(key) && Math.round(x * 10) / 10 !== x) out.push(`${p}: more than one decimal`);
      if (parent && isOddsNumberKey(key, x) && !hasBook(parent)) out.push(`${p}: odds without a sportsbook`);
      return;
    }
    if (Array.isArray(x)) { x.forEach((y, i) => walk(y, `${p}[${i}]`, parent)); return; }
    if (x && typeof x === "object") {
      const o = x as Record<string, unknown>;
      for (const [k, y] of Object.entries(o)) {
        for (const why of bannedIn(k.replace(/_/g, " "))) out.push(`${p}.${k}: key ${why}`);
        walk(y, `${p}.${k}`, o);
      }
    }
  };
  walk(v, path, null);
  return out;
}

export function enforce<T>(v: T): T {
  const fix = (x: unknown, key: string, parent: Record<string, unknown> | null): unknown => {
    if (typeof x === "string") {
      if (/^https?:\/\//.test(x)) return LINK_OK.test(x) ? x : undefined;
      if (key === "summary") x = summaryWords(x as string);
      const str = x as string;
      if (!bannedIn(str.replace(/https:\/\/educatedbets\.net\/\S*/g, "")).length) return str;
      return cleanSentence(str, 2000) ?? undefined;
    }
    if (typeof x === "number") {
      if (/_pct$/.test(key)) return Math.round(x * 10) / 10;
      if (parent && isOddsNumberKey(key, x) && !hasBook(parent)) return undefined;
      return x;
    }
    if (Array.isArray(x)) return x.map((y) => fix(y, key, parent)).filter((y) => y !== undefined);
    if (x && typeof x === "object") {
      const o = x as Record<string, unknown>;
      const r: Record<string, unknown> = {};
      for (const [k, y] of Object.entries(o)) {
        if (bannedIn(k.replace(/_/g, " ")).length) continue;
        const f = fix(y, k, o);
        if (f !== undefined) r[k] = f;
      }
      return r;
    }
    return x;
  };
  return fix(v, "", null) as T;
}
