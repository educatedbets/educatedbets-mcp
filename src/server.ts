import { createHash } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AnswerCache } from "./answer-cache";
import { enforce } from "./guard";
import type { MainApp } from "./main-app";
import { type Answer, type ToolCtx, type ToolDef, accountNeeded, finish, unavailableNow, withPicture } from "./tools/common";
import { MEMBER_TOOLS } from "./tools/member";
import { PUBLIC_TOOLS } from "./tools/public";
import { DISCLOSURE, SITE, tagLinks, type Who } from "./wording";

export const ALL_TOOLS: ToolDef[] = [...PUBLIC_TOOLS, ...MEMBER_TOOLS];

const SITE_ORIGIN = (process.env.MCP_SITE_URL || "https://educatedbets.net").replace(/\/+$/, "");
/** RFC 9728 protected resource metadata for this server (served by the main app). */
export const RESOURCE_METADATA_URL = `${SITE_ORIGIN}/.well-known/oauth-protected-resource/mcp`;
/** The WWW-Authenticate challenge: on HTTP 401s, and in a member tool's result for ChatGPT (below). */
export const challenge = (metadataUrl: string, error: string | null, description: string): string =>
  `Bearer realm="educatedbets"${error ? `, error="${error}"` : ""}, error_description="${description.replace(/["\\]/g, "")}", resource_metadata="${metadataUrl}", scope="mcp"`;

/**
 * Per-tool auth for ChatGPT (OpenAI "Triggering authentication UI", 12-21): no-account tools run anonymously and
 * also with a sign-in; member tools need the sign-in. Other clients ignore this _meta.
 */
const SIGN_IN = { type: "oauth2", scopes: ["mcp"] } as const;
export const securitySchemesFor = (t: ToolDef) => (t.anonymous ? [{ type: "noauth" }, SIGN_IN] : [SIGN_IN]);

/** The first 512 characters stand alone (OpenAI's guide); key details come after. Designer cold read 12-19. */
export const SERVER_INSTRUCTIONS =
  "EducatedBets is a sports analytics site. Use these tools when someone asks about today's games, which side we lean to and why, " +
  "the odds and which sportsbook has them, how the line has moved, or how our leans have done. A lean is our read of a game, never a sure thing. " +
  "Without an account: the schedule, one game's score, odds and injuries, the Lean of the day, line moves, recent results and the full record. " +
  "Signed in to their EducatedBets account: what their plan shows on the site. Always give the link in the answer. " +
  `Times are US Eastern. ${DISCLOSURE} Gambling problem? Call 1-800-GAMBLER. ` +
  "Members connect by signing in when the app asks (OAuth), or with a personal key from educatedbets.net (Profile, then Connect an assistant) " +
  "sent as Authorization: Bearer. Where neither works, only the tools that need no account are available.";

/** Added to every member tool's description. */
export const KEY_NOTE = "Needs the member's EducatedBets account: sign in when asked, or a member key.";

export interface CallLog { tool: string; ok: boolean; ms: number; argsHash: string; gameIds: string | null }

/** Runs one tool for one caller: the tool's serializer, the closing line, then the wording guard. */
export async function runTool(t: ToolDef, args: Record<string, unknown>, ctx: ToolCtx): Promise<Answer> {
  let a: Answer;
  if (!t.anonymous && ctx.who.anon) a = accountNeeded(t.name, t.title, ctx.client);
  else {
    try { a = await t.run(args ?? {}, ctx); } catch { a = unavailableNow(`${SITE}/`); }
  }
  return enforce(withPicture(t.noClosingLine ? a : finish(a, ctx.who, t.name), t.name));
}

export function argsHash(args: unknown): string {
  return createHash("sha256").update(JSON.stringify(args ?? {})).digest("hex").slice(0, 32);
}

export function buildServer(opts: {
  app: MainApp; who: Who; onCall?: (c: CallLog) => void; now?: () => number;
  /** No-key answers only (they are the same for everyone). */
  cache?: AnswerCache;
  /** The caller's app (user-agent), e.g. for ChatGPT's sign-in wording. */
  client?: string | null;
  /** The caller's app as a short slug (claude, chatgpt, …, other): every link's utm_source. */
  clientSlug?: string | null;
  /** RFC 9728 metadata URL named in the sign-in challenge (default RESOURCE_METADATA_URL). */
  resourceMetadataUrl?: string;
}): McpServer {
  const metadataUrl = opts.resourceMetadataUrl ?? RESOURCE_METADATA_URL;
  const server = new McpServer(
    { name: "educatedbets", title: "EducatedBets", version: "0.1.0", websiteUrl: SITE },
    { instructions: SERVER_INSTRUCTIONS },
  );
  for (const t of ALL_TOOLS) {
    server.registerTool(t.name, {
      title: t.title,
      description: `${t.anonymous ? t.description : `${t.description} ${KEY_NOTE}`} ${DISCLOSURE}`,
      inputSchema: t.input,
      annotations: {
        title: t.title,
        readOnlyHint: t.readOnly,
        destructiveHint: false,
        idempotentHint: t.readOnly,
        openWorldHint: false,
      },
      _meta: { securitySchemes: securitySchemesFor(t) },
    }, async (args: Record<string, unknown>) => {
      const started = Date.now();
      const ctx: ToolCtx = { app: opts.app, who: opts.who, now: opts.now ? opts.now() : Date.now(), client: opts.client ?? null };
      const raw = opts.cache && opts.who.anon && t.anonymous
        ? await opts.cache.through(t.name, args, () => runTool(t, args, ctx), (v) => v.available !== false && v.locked !== true)
        : await runTool(t, args, ctx);
      // After the cache: the cached copy carries the utm_source=mcp placeholder, each caller gets its own app's tag.
      const a = tagLinks(raw, opts.clientSlug);
      const ok = a.available !== false && a.locked !== true;
      const gid = typeof args?.game_id === "string" ? args.game_id.slice(0, 80) : null;
      opts.onCall?.({ tool: t.name, ok, ms: Date.now() - started, argsHash: argsHash(args), gameIds: gid });
      const content = [{ type: "text" as const, text: JSON.stringify(a) }];
      // A member tool with no sign-in (only ChatGPT gets this far: other HTTP clients get the 401 in http.ts): an error
      // result carrying the challenge, which is what makes ChatGPT show its "Connect" sign-in.
      if (!t.anonymous && opts.who.anon) {
        return {
          content, structuredContent: a, isError: true,
          _meta: { "mcp/www_authenticate": [challenge(metadataUrl, "invalid_token", "Sign in to EducatedBets for this tool")] },
        };
      }
      return { content, structuredContent: a };
    });
  }
  return server;
}
