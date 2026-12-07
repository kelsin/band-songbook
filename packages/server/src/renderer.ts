// Renderer entry (`node dist/renderer.mjs`): LilyPond-only service on 0.0.0.0:8081. Holds
// no secrets or data; SONGBOOK_RENDERER_TOKEN, if set, is required as a bearer token.
import { enableSweepAfterRun, lilypondLimits } from "./lilypond";
import { buildRendererApp } from "./rendererServer";

const limits = lilypondLimits();
if (limits.required && !limits.prlimit) {
  throw new Error("LILYPOND_REQUIRE_LIMITS=1 but prlimit is unavailable (Linux with util-linux required)");
}
enableSweepAfterRun();
const token = process.env.SONGBOOK_RENDERER_TOKEN?.trim() || null;
const app = buildRendererApp({ token });

const shutdown = () => {
  void app.close().then(() => process.exit(0));
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

await app.listen({ host: "0.0.0.0", port: 8081 });
console.log(`renderer listening on 0.0.0.0:8081 (token ${token ? "required" : "not required"}, limits ${limits.prlimit ?? "NOT available"})`);
