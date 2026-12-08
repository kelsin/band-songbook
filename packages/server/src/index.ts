// Server entry: reads the environment, reindexes songs and backfills missing renders
// (createDeps), serves the API and the built PWA, and listens on 0.0.0.0:3000.
import { buildApp, createDeps } from "./app";
import { loadEnv } from "./config";
import { lilypondLimits } from "./lilypond";
import { createProviders } from "./providers";
import { registerStatic } from "./static";

const env = loadEnv();

if (env.renderer) {
  console.log(`Renderer: ${env.renderer.url} (full LilyPond in the isolated renderer service; in-process rendering is off)`);
} else {
  const limits = lilypondLimits();
  if (limits.required && !limits.prlimit) {
    // Renders would all fail closed; refuse to start rather than serve a broken library.
    throw new Error("LILYPOND_REQUIRE_LIMITS=1 but prlimit is unavailable (Linux with util-linux required)");
  }
  console.log(
    "Renderer: in-process, strict mode (source allowlist: no Scheme, \\new, \\set, \\override). Set SONGBOOK_RENDERER_URL to use the isolated renderer service for full LilyPond.",
  );
  console.log(
    limits.prlimit
      ? `LilyPond resource limits: enforced via ${limits.prlimit}${limits.required ? " (required)" : ""}`
      : "LilyPond resource limits: NOT available (development only; set LILYPOND_REQUIRE_LIMITS=1 in production)",
  );
}

const deps = createDeps({ dataDir: env.dataDir, auth: { baseUrl: env.baseUrl, providers: createProviders(env.providers) } });
// Warnings and errors only (failed sign-ins, unhandled errors), as JSON on stdout.
const app = buildApp(deps, { logLevel: "warn" });
registerStatic(app, env.webDir);

void deps.backfilled.then(() => console.log("render backfill complete"));

const shutdown = () => {
  void app.close().then(() => process.exit(0));
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

await app.listen({ host: "0.0.0.0", port: 3000 });
console.log(`songbook listening on 0.0.0.0:3000 (data ${env.dataDir}, public URL ${env.baseUrl})`);
