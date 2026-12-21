/**
 * The MCP server's only data source: the main app's own endpoints, called AS the key's member (x-mcp-key +
 * x-mcp-internal; main app lib/mcp-internal-auth.ts) so every gate and counter applies unchanged. Anonymous calls
 * carry no key and see exactly what a signed-out visitor sees.
 */
export interface AppAnswer { status: number; body: any }

export interface MainApp {
  get(path: string, query?: Record<string, string | number | undefined>): Promise<AppAnswer>;
  post(path: string, body: unknown): Promise<AppAnswer>;
}

export interface MainAppOptions {
  baseUrl: string;
  internalSecret: string;
  key: string | null;
  clientIp?: string | null;
  clientName?: string | null;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export function createMainApp(o: MainAppOptions): MainApp {
  const base = o.baseUrl.replace(/\/+$/, "");
  const f = o.fetchImpl ?? fetch;
  const memo = new Map<string, Promise<AppAnswer>>(); // one tool call never asks the same GET twice

  const headers = (): Record<string, string> => {
    const h: Record<string, string> = { accept: "application/json", "user-agent": "educatedbets-mcp/1" };
    if (o.internalSecret) h["x-mcp-internal"] = o.internalSecret;
    if (o.key) h["x-mcp-key"] = o.key;
    if (o.clientName) h["x-mcp-client"] = o.clientName.slice(0, 80);
    if (o.clientIp) { h["x-forwarded-for"] = o.clientIp; h["x-mcp-client-ip"] = o.clientIp; }
    return h;
  };

  async function call(method: "GET" | "POST", url: string, body?: unknown): Promise<AppAnswer> {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), o.timeoutMs ?? 10_000);
    try {
      const res = await f(url, {
        method,
        headers: body === undefined ? headers() : { ...headers(), "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctl.signal,
        redirect: "manual",
      });
      const text = await res.text();
      let parsed: unknown = null;
      try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
      return { status: res.status, body: parsed };
    } catch {
      return { status: 599, body: null };
    } finally {
      clearTimeout(t);
    }
  }

  return {
    get(path, query) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== "") qs.set(k, String(v));
      const url = `${base}${path}${qs.size ? `?${qs}` : ""}`;
      let p = memo.get(url);
      if (!p) { p = call("GET", url); memo.set(url, p); }
      return p;
    },
    post(path, body) {
      return call("POST", `${base}${path}`, body ?? {});
    },
  };
}
