#!/bin/sh
# Talk to the hosted server with plain HTTP (Streamable HTTP, JSON responses). No account needed for these.
URL=https://educatedbets.net/mcp
H='-H content-type:application/json -H accept:application/json,text/event-stream'

# 1. List the tools
curl -s $H "$URL" -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

# 2. Today's games (no account)
curl -s $H "$URL" -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"todays_games","arguments":{"league":"NBA"}}}'

# 3. The Lean of the day (no account)
curl -s $H "$URL" -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"lean_of_the_day","arguments":{}}}'

# 4. A member tool without signing in answers HTTP 401 with the sign-in challenge:
#    WWW-Authenticate: Bearer ... resource_metadata="https://educatedbets.net/.well-known/oauth-protected-resource/mcp"
curl -si $H "$URL" -d '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"my_plan","arguments":{}}}' | head -5

# 5. The same with a member key (Profile, then Connect an assistant) or an OAuth access token
# curl -s $H -H "authorization: Bearer $EDUCATEDBETS_KEY" "$URL" -d '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"my_plan","arguments":{}}}'
