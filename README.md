# EducatedBets MCP server
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-educatedbets-educatedbets-mcp-8a49c4fb/badge.svg)](https://www.tensorblock.co/mcp/servers/github-educatedbets-educatedbets-mcp-8a49c4fb)


[![EducatedBets MCP connector](https://glama.ai/mcp/connectors/net.educatedbets/educatedbets/badges/score.svg)](https://glama.ai/mcp/connectors/net.educatedbets/educatedbets)
[![MCP Registry](https://img.shields.io/badge/MCP_Registry-net.educatedbets%2Feducatedbets-blue)](https://registry.modelcontextprotocol.io/?q=educatedbets)
[![Endpoint](https://img.shields.io/badge/endpoint-educatedbets.net%2Fmcp-0b7)](https://educatedbets.net/mcp)
[![License: MIT](https://img.shields.io/badge/license-MIT-lightgrey)](LICENSE)

Ask your AI assistant about tonight's games. EducatedBets is a sports research site: today's games, which side we lean to and why, the odds and which sportsbook has them, how the line has moved, injuries, and every result we have had, graded in public.

This repository is the source of the **remote MCP server** that runs at:

```
https://educatedbets.net/mcp
```

Transport: Streamable HTTP (stateless, JSON responses). Listed in the official MCP Registry as `net.educatedbets/educatedbets`. Guide for people: https://educatedbets.net/mcp

**Research, not advice. 21+, bet responsibly.** Leans are research, never a sure thing. Nothing here places a bet or moves money. Gambling problem? Call 1-800-GAMBLER.

## What is open and what is hosted

| Part | Where |
|---|---|
| The MCP server: tools, input checks, answer shaping, wording rules, rate limits, sign-in challenge, usage counter | **This repo** (MIT) |
| The EducatedBets web app it reads from: games, odds, models, plan gates, accounts, the OAuth sign-in and consent page | Hosted at educatedbets.net, closed source |

The server has no database and no model of its own. Every tool calls the web app's own HTTP endpoints, as a signed-out visitor or as the signed-in member, so an answer never shows more than that member's plan shows on the site. The server talks to the web app with a shared secret (`MCP_INTERNAL_SECRET`, an environment variable, never in this repo); the web app checks the member's key or sign-in again on every call. You can run this code, but without the EducatedBets web app behind it there is no data: it is published so you can read exactly what the connector does.

## Tools

28 tools. Every tool is read-only except `open_breakdown`, which uses one of the member's daily breakdown opens.

### No account needed (8)

| Tool | Ask |
|---|---|
| `todays_games` | What games are on tonight? Start times (US Eastern), status and scores. |
| `game_score` | What's the score of that game? |
| `lean_of_the_day` | What is the Lean of the day? The one game we open in full for everyone: side, the chance we give it, posted odds with the sportsbook, reasons for and against. |
| `game_odds` | What are the odds on that game, and where? To win, spread and total at two named sportsbooks. |
| `game_injuries` | Who is hurt for that game? |
| `line_moves` | Has the line moved? Opening and current spread and total, or today's biggest moves. |
| `results` | How did your latest leans finish? |
| `track_record` | How accurate have you been? Wins and losses overall, last 7 and 30 days, by league. |

### Signed in, or with a member key (20)

What each one shows depends on the member's plan (Free, Analyst, Pro, Elite), exactly as on the site.

`my_plan`, `game_lean`, `breakdown`, `open_breakdown`, `best_odds`, `better_odds`, `leans_by_value`, `line_history`, `market_signals`, `beta_tests`, `sim_lab`, `angle_screener`, `same_game_parlays`, `player_props`, `prop_scanner`, `injuries`, `matchup_facts`, `likely_scores`, `my_bets`, `custom_alerts`.

When a member asks for something their plan does not include, the answer says so in one plain line with a link to the plans page. Answers carry no other sign-up or sales line.

## Connect

EducatedBets is listed in Claude's connector directory: in Claude, open Settings → Connectors, browse, and search for EducatedBets.

### Claude (web, desktop, phone)

Settings → Connectors → **Add custom connector** → paste `https://educatedbets.net/mcp` → **Add**. The no-account tools work at once. The first time you ask a member question, Claude shows **Connect**: sign in to EducatedBets (Google, email code or password), read the consent page and choose **Allow**.

### Claude Code

```sh
claude mcp add --transport http educatedbets https://educatedbets.net/mcp
# then run /mcp inside Claude Code to sign in, or use a member key instead:
claude mcp add --transport http educatedbets https://educatedbets.net/mcp --header "Authorization: Bearer YOUR_KEY"
```

### Any app that takes a remote MCP server

```json
{
  "mcpServers": {
    "educatedbets": {
      "url": "https://educatedbets.net/mcp",
      "headers": { "Authorization": "Bearer YOUR_KEY" }
    }
  }
}
```

Leave `headers` out for the no-account tools. More in [`examples/`](examples): `curl.sh` (raw JSON-RPC), `client.mjs` (official TypeScript SDK), `claude-code.sh`, `mcp.json`, `prompts.md`.

**ChatGPT** (web): Plugins, then **Add custom MCP server**, paste the URL and choose **OAuth or no authentication**. The no-account tools work straight away; a member tool makes ChatGPT offer to connect your EducatedBets account.

## Auth

Two ways to be a member, both sent as `Authorization: Bearer …`:

1. **OAuth 2.1 sign-in** (what Claude uses), per the MCP authorization spec:
   - A member tool called with no credential answers **HTTP 401** with `WWW-Authenticate: Bearer … resource_metadata="https://educatedbets.net/.well-known/oauth-protected-resource/mcp"` ("lazy" sign-in: `initialize`, `tools/list` and the no-account tools never ask).
   - ChatGPT instead gets a normal JSON-RPC result with `isError: true` and `_meta["mcp/www_authenticate"]` carrying the same challenge, and every tool declares `_meta.securitySchemes` (`noauth` + `oauth2` for the no-account tools, `oauth2` for member tools), which is how ChatGPT decides to show its sign-in.
   - Protected resource metadata (RFC 9728) names the authorization server `https://educatedbets.net`, whose metadata (RFC 8414) is at `/.well-known/oauth-authorization-server`.
   - Dynamic client registration (RFC 7591), public clients only. Redirect URIs must be Claude's callback (`https://claude.ai/api/mcp/auth_callback`, `https://claude.com/api/mcp/auth_callback`) or a loopback address (port ignored, for Claude Code and other native apps).
   - Authorization code with **PKCE S256 only**; `state` and `iss` returned; the member approves on a consent page after the site's normal sign-in.
   - Access tokens last 1 hour. Refresh tokens rotate on every use; presenting a used refresh token or a used code again ends that whole sign-in. Revocation at `/oauth/revoke` (RFC 7009). Only hashes of tokens are stored.
2. **Member key** (`ebk_…`): made on educatedbets.net under Profile → Connect an assistant, shown once, up to five, removable at any time.

Either credential is checked by the web app on every tool call, so a removed key or an ended sign-in stops working at once. A password reset ends all of a member's keys and sign-ins.

## What is logged

For each tool call the server sends one row to the web app's call log:

- the tool name, whether it worked and how long it took, and the time;
- the game id, if the call was about one game;
- a one-way hash (SHA-256) of the tool's arguments, **not** the arguments themselves;
- for members only: which key or sign-in made the call (key id or account id);
- a hashed (salted SHA-256) form of the caller's network address.

It also keeps a daily count of calls per tool, per app (Claude, ChatGPT, Cursor, …) and per keyed/no-key, with nothing personal in it (Redis, 90 days). See [`src/log.ts`](src/log.ts), [`src/server.ts`](src/server.ts) (`argsHash`) and [`src/usage.ts`](src/usage.ts).

The server never receives your conversation with the assistant: only the tool the assistant chose and what it filled in. It writes no request log of its own. No-account answers are cached for 45 seconds (the same answer for everyone). Privacy policy: https://educatedbets.net/privacy (section 2.10).

## Limits

- No account: 300 calls a minute and 6,000 an hour per address.
- Members: 30 a minute, and a daily cap by plan (Free/trial 200, Analyst 300, Pro 500, Elite 2,000).

## Run it yourself

```sh
cp .env.example .env     # fill in MAIN_APP_URL and MCP_INTERNAL_SECRET
npm install
npm test                 # 180+ tests: every tool on every plan, wording rules, auth, limits
npm run build && npm start
```

Or `docker build -t educatedbets-mcp . && docker run --env-file .env -p 8090:8090 educatedbets-mcp`. Environment variables are listed in [`.env.example`](.env.example). Without the EducatedBets web app behind `MAIN_APP_URL` the tools have no data.

## Leagues

NFL, NBA, NHL, MLB, college football, college basketball, soccer (Premier League, Champions League, MLS and more) and UFC, in season.

## Security

Please report problems to educatedbetscs@gmail.com. Do not open a public issue for a security problem.

## Try it on Glama

The server is listed as a [Glama connector](https://glama.ai/mcp/connectors/net.educatedbets/educatedbets) and [server](https://glama.ai/mcp/servers/educatedbets/educatedbets-mcp). There you can browse its tools, check its quality score, and test it online with Glama's [MCP Inspector](https://glama.ai/mcp/inspector) before adding it to your assistant.

## Where it is listed

- Official MCP Registry: [`net.educatedbets/educatedbets`](https://registry.modelcontextprotocol.io/?q=educatedbets)
- Claude's connector directory (Settings → Connectors → browse)
- Glama: [connector](https://glama.ai/mcp/connectors/net.educatedbets/educatedbets) · [server](https://glama.ai/mcp/servers/educatedbets/educatedbets-mcp)
- MCP Servers: [mcpservers.org](https://mcpservers.org/servers/educatedbets-net-mcp)

## Links

- Site: https://educatedbets.net
- Connector guide: https://educatedbets.net/mcp
- Betting splits by league: https://educatedbets.net/betting-splits
- Public record: https://educatedbets.net/report-card
- Responsible gambling: https://educatedbets.net/responsible-gambling

## License

MIT, see [LICENSE](LICENSE). "EducatedBets" and the site's data are not covered by the license.
