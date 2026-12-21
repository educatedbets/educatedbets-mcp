/** Batches mcp_calls rows to the main app (POST /api/mcp/internal/log, shared secret). A lost row never fails a call. */
export interface LogRow {
  tool: string; ok: boolean; ms: number; argsHash: string; gameIds: string | null;
  keyId: number | null; uid: number | null; ipHash: string | null;
}

export function createCallLog(opts: { mainAppUrl: string; internalSecret: string; flushMs?: number; fetchImpl?: typeof fetch }) {
  const f = opts.fetchImpl ?? fetch;
  let buf: LogRow[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;

  async function flush(): Promise<void> {
    timer = null;
    if (!buf.length) return;
    const calls = buf.slice(0, 50);
    buf = buf.slice(50);
    try {
      await f(`${opts.mainAppUrl.replace(/\/+$/, "")}/api/mcp/internal/log`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-mcp-internal": opts.internalSecret },
        body: JSON.stringify({ calls }),
        signal: AbortSignal.timeout(5000),
      });
    } catch { /* dropped */ }
    if (buf.length) schedule();
  }
  function schedule() { if (!timer) timer = setTimeout(() => { void flush(); }, opts.flushMs ?? 2000); }

  return {
    push(row: LogRow) { if (buf.length < 5000) buf.push(row); schedule(); },
    flush,
  };
}
