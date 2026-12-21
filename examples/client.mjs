// A tiny MCP client with the official SDK: lists the tools and asks for today's games.
//   npm i @modelcontextprotocol/sdk && node examples/client.mjs
// Members: EDUCATEDBETS_KEY=ebk_... node examples/client.mjs   (adds the member tools)
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const key = process.env.EDUCATEDBETS_KEY;
const transport = new StreamableHTTPClientTransport(new URL("https://educatedbets.net/mcp"), {
  requestInit: key ? { headers: { Authorization: `Bearer ${key}` } } : undefined,
});
const client = new Client({ name: "educatedbets-example", version: "1.0.0" });
await client.connect(transport);

const { tools } = await client.listTools();
console.log(tools.map((t) => t.name).join(", "));

const games = await client.callTool({ name: "todays_games", arguments: {} });
console.log(games.structuredContent?.summary ?? games.content?.[0]?.text);

if (key) {
  const plan = await client.callTool({ name: "my_plan", arguments: {} });
  console.log(plan.structuredContent?.summary);
}
await client.close();
