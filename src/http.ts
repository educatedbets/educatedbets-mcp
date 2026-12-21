/**
 * Streamable HTTP endpoint (stateless): POST /mcp. GET/DELETE /mcp answer 405. GET /health for the container check.
 * Auth: `Authorization: Bearer ebk_…` (a member's personal key), `Bearer ebo_…` (an OAuth access token from the main
 * app's authorization server), or nothing (anonymous). Either credential is passed through to the main app on every
 * call (x-mcp-key + x-mcp-internal), where it is checked again, so a removed key or a revoked sign-in stops at once.
 * Lazy sign-in (MCP authorization spec; Claude's "lazy authentication"): without a credential, initialize, tools/list
 * and the no-account tools work; a tools/call for a member tool answers HTTP 401 with a WWW-Authenticate challenge
 * pointing at the protected resource metadata, which starts the OAuth sign-in in the client.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMainApp, type MainApp } from "./main-app";
import { createAnswerCache, type AnswerStore } from "./answer-cache";
import { checkLimits, type AnonLimits, type Counter } from "./rate-limit";
import { ALL_TOOLS, buildServer, type CallLog } from "./server";
import type { Usage } from "./usage";
import { ANON, clientSlug, type ClientSlug, type Who } from "./wording";

export interface HttpDeps {
  mainAppUrl: string;
  internalSecret: string;
  counter: Counter;
  /** Ships call rows to the main app's mcp_calls log (batched). */
  log: (row: CallLog & { keyId: number | null; uid: number | null; ipHash: string | null }) => void;
  makeApp?: (key: string | null, ip: string | null, client: string | null) => MainApp;
  trustProxy?: boolean;
  maxBodyBytes?: number;
  /** Where no-key answers are cached (Redis or memory); without it nothing is cached. */
  answerStore?: AnswerStore;
  /** Overrides the no-key limits (tests). */
  anonLimits?: AnonLimits;
  /** The public page's HTML (default: dist/mcp.html beside the bundle, or public/mcp.html in the source tree). */
  pageHtml?: string | null;
  /** Counts calls by tool × app × key/no key per UTC day (no personal data); read at GET /internal/usage. */
  usage?: Usage;
  /** RFC 9728 metadata URL for the 401 challenge (default: <site>/.well-known/oauth-protected-resource/mcp). */
  resourceMetadataUrl?: string;
}

/** CSP for the public page: the two hashes change whenever its style or script block changes. */
export const PAGE_CSP = "default-src 'none'; style-src 'sha256-A3Sj9eKCSNbPbxv7HasOUAqOCVM+c7lzWs+tErjFXrY='; script-src 'sha256-BcYeuRxvliRA/kjKCm8gEEa89rMApWpwgsQebc+a1Gw='; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export function loadPage(): string | null {
  for (const rel of ["./mcp.html", "../public/mcp.html"]) {
    try { return readFileSync(new URL(rel, import.meta.url), "utf8"); } catch { /* next */ }
  }
  return null;
}
/** A browser or crawler (Accept has text/html, any type, or none) gets the page; an MCP client asking for a
 *  stream (text/event-stream) or for JSON only does not. 12-19: crawlers sending Accept: *\/* got 405. */
const wantsPage = (req: IncomingMessage): boolean => {
  const a = String(req.headers.accept ?? "").toLowerCase().trim();
  if (a.includes("text/event-stream")) return false;
  return a === "" || a.includes("text/html") || a.includes("*/*");
};

/** A member key (ebk_) or an OAuth access token (ebo_): same shape, both checked by the main app. */
const KEY_RE = /^eb[ko]_[A-Za-z0-9_-]{43}$/;
/** Member tools: calling one without a credential answers 401 (the sign-in challenge). */
const MEMBER_TOOL_NAMES = new Set(ALL_TOOLS.filter((t) => !t.anonymous).map((t) => t.name));
const SITE_ORIGIN = (process.env.MCP_SITE_URL || "https://educatedbets.net").replace(/\/+$/, "");
export const RESOURCE_METADATA_URL = `${SITE_ORIGIN}/.well-known/oauth-protected-resource/mcp`;
export const challenge = (metadataUrl: string, error: string | null, description: string): string =>
  `Bearer realm="educatedbets"${error ? `, error="${error}"` : ""}, error_description="${description.replace(/["\\]/g, "")}", resource_metadata="${metadataUrl}", scope="mcp"`;
/** initialize / tools/list may reuse a key check this young; a tools/call always checks the key again, so a removed
 * key gets the 401 on its very next call. */
const WHO_TTL_MS = 30_000;
const KEY_PLACE = "Make a new one on educatedbets.net: Profile, then Connect an assistant.";

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (res.headersSent) return;
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers });
  res.end(JSON.stringify(body));
}
const rpcError = (code: number, message: string, id: unknown = null) => ({ jsonrpc: "2.0", error: { code, message }, id: id ?? null });
const idOf = (m: unknown): unknown => (m && typeof m === "object" ? (m as { id?: unknown }).id ?? null : null);

function clientIp(req: IncomingMessage, trustProxy: boolean): string | null {
  if (trustProxy) {
    const xff = String(req.headers["x-forwarded-for"] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    if (xff.length) return xff[xff.length - 1]; // the address our own proxy saw
  }
  return req.socket.remoteAddress ?? null;
}
export const ipHashOf = (ip: string | null): string | null =>
  ip ? createHash("sha256").update(`${process.env.MCP_IP_SALT ?? process.env.MCP_INTERNAL_SECRET ?? "eb"}|${ip}`).digest("hex").slice(0, 16) : null;

async function readBody(req: IncomingMessage, max: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) throw Object.assign(new Error("too large"), { code: 413 });
    chunks.push(c as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : undefined;
}

/** The initialize message's clientInfo.name, if this request carries one. */
function initClientName(body: unknown): string | null {
  const msgs = Array.isArray(body) ? body : [body];
  for (const m of msgs) {
    if (m && typeof m === "object" && (m as { method?: unknown }).method === "initialize") {
      const n = (m as { params?: { clientInfo?: { name?: unknown } } }).params?.clientInfo?.name;
      if (typeof n === "string") return n.slice(0, 120);
    }
  }
  return null;
}

/** Constant-time check of the shared secret (≥16 chars, or nothing matches). */
function secretOk(given: unknown, secret: string): boolean {
  if (typeof given !== "string" || secret.length < 16) return false;
  const a = Buffer.from(given), b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

const isToolCall = (body: unknown): boolean =>
  Array.isArray(body) ? body.some(isToolCall) : !!body && typeof body === "object" && (body as { method?: unknown }).method === "tools/call";
/** The tool a tools/call names, if any. */
const toolNameOf = (call: unknown): string | null => {
  const n = (call as { params?: { name?: unknown } } | undefined)?.params?.name;
  return typeof n === "string" ? n : null;
};

export function createHandler(deps: HttpDeps) {
  const whoCache = new Map<string, { who: Who; exp: number }>();
  const makeApp = deps.makeApp ?? ((key, ip, client) => createMainApp({ baseUrl: deps.mainAppUrl, internalSecret: deps.internalSecret, key, clientIp: ip, clientName: client }));

  const cache = deps.answerStore ? createAnswerCache(deps.answerStore) : undefined;
  const metadataUrl = deps.resourceMetadataUrl ?? RESOURCE_METADATA_URL;
  const page = deps.pageHtml === undefined ? loadPage() : deps.pageHtml;
  /**
   * The server is stateless, so a tools/call does not say which app sent it: the app named at initialize is kept here
   * (memory only, 6 h, keyed by the hashed address + user-agent) and used for later calls from the same caller.
   */
  const appByCaller = new Map<string, { slug: ClientSlug; exp: number }>();
  const APP_TTL_MS = 6 * 3600_000;
  function appSlug(ipHash: string | null, ua: string | null, initName: string | null): ClientSlug {
    const k = createHash("sha256").update(`${ipHash ?? ""}|${ua ?? ""}`).digest("hex").slice(0, 24);
    if (initName != null) {
      const slug = clientSlug(initName) ?? clientSlug(ua) ?? "other";
      if (appByCaller.size > 20_000) appByCaller.clear();
      appByCaller.set(k, { slug, exp: Date.now() + APP_TTL_MS });
      return slug;
    }
    const hit = appByCaller.get(k);
    if (hit && hit.exp > Date.now()) return hit.slug;
    return clientSlug(ua) ?? "other";
  }

  async function resolveWho(key: string, app: MainApp, fresh: boolean): Promise<Who | null> {
    const h = createHash("sha256").update(key).digest("hex");
    const hit = whoCache.get(h);
    if (!fresh && hit && hit.exp > Date.now()) return hit.who;
    const r = await app.get("/api/mcp/internal/whoami");
    if (r.status === 401) { whoCache.delete(h); return null; }
    if (r.status !== 200 || !r.body || typeof r.body.uid !== "number") throw new Error("whoami failed");
    const who: Who = { anon: false, level: Number(r.body.level) || 0, trial: r.body.trial === true, keyId: Number(r.body.keyId) || null, uid: r.body.uid };
    whoCache.set(h, { who, exp: Date.now() + WHO_TTL_MS });
    if (whoCache.size > 10_000) whoCache.clear();
    return who;
  }

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = (req.url ?? "/").split("?")[0];
    if (path === "/health" || path === "/healthz") { json(res, 200, { ok: true }); return; }
    // Internal only (Traefik routes /mcp and /mcp/* here, not this path), and the shared secret is required anyway.
    if (path === "/internal/usage") {
      if (req.method !== "GET" || !deps.usage || !secretOk(req.headers["x-mcp-internal"], deps.internalSecret)) { json(res, 404, { error: "Not found." }); return; }
      const days = Number(new URL(req.url ?? "/", "http://x").searchParams.get("days") ?? 7);
      try { json(res, 200, await deps.usage.report(days)); } catch { json(res, 503, { error: "Usage is not available right now." }); }
      return;
    }
    if (path !== "/mcp") { json(res, 404, { error: "Not found. The MCP endpoint is /mcp." }); return; }
    if ((req.method === "GET" || req.method === "HEAD") && page && wantsPage(req)) {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300", vary: "Accept",
        "content-security-policy": PAGE_CSP, "x-content-type-options": "nosniff", "content-length": String(Buffer.byteLength(page)),
      });
      res.end(req.method === "HEAD" ? undefined : page);
      return;
    }
    if (req.method !== "POST") {
      if (req.method === "HEAD") { res.writeHead(405, { allow: "POST", vary: "Accept" }); res.end(); return; }
      json(res, 405, rpcError(-32000, "Method not allowed."), { allow: "POST", vary: "Accept" });
      return;
    }

    const auth = String(req.headers.authorization ?? "");
    const bearer = /^Bearer\s+(.+)$/i.exec(auth)?.[1]?.trim() ?? null;
    if (bearer && !KEY_RE.test(bearer)) {
      json(res, 401, rpcError(-32001, "That is not an EducatedBets key or sign-in. Connect your account again, or make a key on educatedbets.net: Profile, then Connect an assistant."), { "www-authenticate": challenge(metadataUrl, "invalid_token", "Unknown credential") });
      return;
    }
    const ip = clientIp(req, deps.trustProxy ?? true);
    const ipHash = ipHashOf(ip);
    const client = typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"].slice(0, 80) : null;
    const app = makeApp(bearer, ip, client);

    let body: unknown;
    try { body = await readBody(req, deps.maxBodyBytes ?? 16_384); } catch (e) {
      json(res, (e as { code?: number }).code === 413 ? 413 : 400, rpcError(-32700, "Bad request body."));
      return;
    }
    const toolCall = Array.isArray(body) ? body.find(isToolCall) : isToolCall(body) ? body : undefined;
    const slug = appSlug(ipHash, client, initClientName(body));

    let who: Who = ANON;
    if (bearer) {
      try {
        const w = await resolveWho(bearer, app, !!toolCall);
        if (!w) {
          const msg = bearer.startsWith("ebo_") ? "Your EducatedBets sign-in has expired or was ended. Connect your account again." : `This key was removed or does not exist. ${KEY_PLACE}`;
          json(res, 401, rpcError(-32001, msg, idOf(toolCall)), { "www-authenticate": challenge(metadataUrl, "invalid_token", "The credential expired or was revoked") });
          return;
        }
        who = w;
      } catch {
        json(res, 503, rpcError(-32603, "EducatedBets is not answering right now. Please try again in a minute.", idOf(toolCall)));
        return;
      }
    }

    // Lazy sign-in: a member tool called with no credential gets the HTTP 401 challenge, before the MCP SDK runs (a tool
    // result inside a 200 would never start the client's sign-in). ChatGPT cannot complete our sign-in (its callback is
    // not on our allow-list), so it keeps the plain-text answer that names what the tool needs.
    if (!bearer) {
      const calls = Array.isArray(body) ? body.filter(isToolCall) : toolCall ? [toolCall] : [];
      if (slug !== "chatgpt" && calls.some((c) => MEMBER_TOOL_NAMES.has(toolNameOf(c) ?? ""))) {
        const text = "This needs your EducatedBets account. Connect it when your app asks you to sign in, or add a member key.";
        res.writeHead(401, { "content-type": "application/json", "cache-control": "no-store", "www-authenticate": challenge(metadataUrl, "invalid_token", "Sign in to EducatedBets for this tool") });
        res.end(JSON.stringify({ error: "invalid_token", error_description: text }));
        return;
      }
    }

    // A batch would let several tool calls ride on one rate-limit charge: at most one tools/call per request.
    if (Array.isArray(body) && body.filter(isToolCall).length > 1) {
      json(res, 400, rpcError(-32600, "Send one tools/call per request."));
      return;
    }
    if (toolCall) {
      const wait = await checkLimits(deps.counter, who, ipHash, undefined, deps.anonLimits);
      if (wait != null) {
        const text = `Too many calls in a short time. Please wait ${wait} seconds and try again.`;
        const headers = { "retry-after": String(wait) };
        // Answer the tool call itself (its id echoed) so the assistant reads the sentence, not a transport failure.
        if (!Array.isArray(body)) json(res, 200, { jsonrpc: "2.0", id: idOf(toolCall), result: { content: [{ type: "text", text }], isError: true } }, headers);
        else json(res, 429, rpcError(-32002, text, idOf(toolCall)), headers);
        return;
      }
    }

    const server = buildServer({
      app, who, cache, clientSlug: slug,
      // Member tools say they do not work in ChatGPT yet: by the app named at initialize, or the user-agent.
      client: slug === "chatgpt" && !/openai|chatgpt/i.test(client ?? "") ? "chatgpt" : client,
      onCall: (c) => {
        deps.log({ ...c, keyId: who.keyId, uid: who.uid, ipHash });
        void deps.usage?.record(c.tool, slug, !who.anon);
      },
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => { void transport.close(); void server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch {
      json(res, 500, rpcError(-32603, "Internal error."));
    }
  };
}

export function startHttp(deps: HttpDeps, port: number, host = "0.0.0.0"): http.Server {
  const handler = createHandler(deps);
  const s = http.createServer((req, res) => { void handler(req, res); });
  s.requestTimeout = 30_000;
  s.headersTimeout = 15_000;
  s.listen(port, host);
  return s;
}
