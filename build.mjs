import path from "node:path";
import { fileURLToPath } from "node:url";
import { copyFile, rm } from "node:fs/promises";
import { build } from "esbuild";

const dir = path.dirname(fileURLToPath(import.meta.url));
await rm(path.resolve(dir, "dist"), { recursive: true, force: true });
await build({
  entryPoints: [path.resolve(dir, "src/index.ts")],
  platform: "node",
  target: "node24",
  bundle: true,
  format: "esm",
  outfile: path.resolve(dir, "dist/index.mjs"),
  sourcemap: "linked",
  logLevel: "info",
  // ESM bundle of CJS deps: give them a require().
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
// The public page served at GET /mcp to browsers (http.ts reads dist/mcp.html beside the bundle).
await copyFile(path.resolve(dir, "public/mcp.html"), path.resolve(dir, "dist/mcp.html"));
