// Bundles the server (and the workspace @songbook/format source) into dist/index.mjs (and the
// renderer service into dist/renderer.mjs) for the Docker image. The server's own npm dependencies stay external and are installed
// next to it (`pnpm deploy --prod`).
import fs from "node:fs";
import { build } from "esbuild";

const pkg = JSON.parse(fs.readFileSync(new URL("./package.json", import.meta.url), "utf8"));
const deps = Object.keys(pkg.dependencies).filter((d) => !d.startsWith("@songbook/"));

await build({
  entryPoints: { index: "src/index.ts", renderer: "src/renderer.ts" },
  outdir: "dist",
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  external: deps.flatMap((d) => [d, `${d}/*`]),
  // Bundled CommonJS (yaml) calls require() for Node built-ins.
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  logLevel: "info",
});
