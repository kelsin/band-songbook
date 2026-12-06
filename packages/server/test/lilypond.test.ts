import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseTuning } from "@songbook/format";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { renderBlock, renderChordDiagram } from "../src/lilypond";

const bin = process.env.LILYPOND_BIN ?? "lilypond";
const lilypondAvailable = spawnSync(bin, ["--version"]).status === 0;
const standard = parseTuning("standard");
const dropD = parseTuning("drop-d");

if (!lilypondAvailable) {
  console.warn(
    `[lilypond.test] '${bin}' not found: skipping rendering tests (set LILYPOND_BIN or run packages/server/scripts/test-in-docker.sh)`,
  );
}

// These must be rejected before LilyPond ever runs, so they do not need it installed.
describe("sandbox rejects unsafe input", () => {
  beforeAll(() => fs.rmSync("/tmp/pwned", { force: true }));

  test("embedded Scheme is not executed", async () => {
    const r = await renderBlock("guitar", `#(system "touch /tmp/pwned") c'4`, standard);
    expect(r.ok).toBe(false);
    expect(fs.existsSync("/tmp/pwned")).toBe(false);
  });

  test("\\include of a host file fails without leaking it", async () => {
    const r = await renderBlock("generic", `\\include "/etc/passwd"`, standard);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).not.toMatch(/root:|nologin|\/bin\//);
  });

  test("Scheme infinite loop is rejected immediately", async () => {
    const start = Date.now();
    const r = await renderBlock("piano", `$(let loop () (loop))`, standard);
    expect(r.ok).toBe(false);
    expect(Date.now() - start).toBeLessThan(1000);
  });

  test("source cannot close the wrapper braces", async () => {
    const r = await renderBlock("generic", `c'4 } \\markup { hi } {`, standard);
    expect(r.ok).toBe(false);
  });

  test("markup commands that read files are not allowed", async () => {
    const r = await renderBlock("generic", `c'4^\\markup \\verbatim-file "/etc/passwd"`, standard);
    expect(r.ok).toBe(false);
  });

  test("chord names are validated before rendering", async () => {
    const r = await renderChordDiagram(`A } #(system "touch /tmp/pwned")`, standard);
    expect(r.ok).toBe(false);
    expect(fs.existsSync("/tmp/pwned")).toBe(false);
  });

  test("tuning strings are validated before rendering", async () => {
    const r = await renderBlock("guitar", "c'4", { name: "x", strings: ["e,> #(system \"x\")"] });
    expect(r.ok).toBe(false);
  });
});

describe.skipIf(!lilypondAvailable)("lilypond rendering", () => {
  test("guitar block renders staff and tab", async () => {
    const r = await renderBlock("guitar", `\\relative c' { d4 e f g }`, standard);
    expect(r).toMatchObject({ ok: true });
    if (!r.ok) return;
    expect(r.staff).toContain("<svg");
    expect(r.tab).toContain("<svg");
  });

  test("piano block renders staff only", async () => {
    const r = await renderBlock("piano", `\\relative c' { d4 e f g }`, standard);
    expect(r).toMatchObject({ ok: true });
    if (!r.ok) return;
    expect(r.staff).toContain("<svg");
    expect(r.tab).toBeUndefined();
  });

  test("drop-D tuning changes the tab", async () => {
    // E2–A2: open/low frets in standard, two frets higher on the dropped 6th string.
    const src = `\\relative c, { e4 f g a }`;
    const a = await renderBlock("guitar", src, standard);
    const b = await renderBlock("guitar", src, dropD);
    if (!a.ok || !b.ok) throw new Error("render failed");
    expect(b.tab).not.toEqual(a.tab);
  });

  test("chord diagram for Am", async () => {
    const r = await renderChordDiagram("Am", standard);
    expect(r).toMatchObject({ ok: true });
    if (!r.ok) return;
    expect(r.svg).toContain("<svg");
  });

  test("unvoiceable chord returns an error", async () => {
    const r = await renderChordDiagram("C#13", standard);
    expect(r.ok).toBe(false);
  });

  test("LilyPond syntax errors return ok:false", async () => {
    const r = await renderBlock("generic", `\\relative c' { d4 \\bar 5 }`, standard);
    expect(r.ok).toBe(false);
  });

  // Under prlimit this either hits the 20 s timeout or the memory cap first.
  test("runaway block is stopped", { timeout: 30_000 }, async () => {
    const start = Date.now();
    const r = await renderBlock("generic", `\\repeat unfold 200000 { c'4 }`, standard);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/timed out|limit exceeded/);
    expect(Date.now() - start).toBeLessThan(25_000);
  });
});

// Deterministic timeout check with a fake LilyPond that never exits and leaves a child
// behind, to prove the whole process group is killed.
describe("timeout", () => {
  let dir: string;
  let saved: string | undefined;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-lilypond-"));
    const script = path.join(dir, "lilypond");
    fs.writeFileSync(script, `#!/bin/sh\nsleep 1000 &\necho $! > ${dir}/child.pid\nwait\n`, { mode: 0o755 });
    saved = process.env.LILYPOND_BIN;
    process.env.LILYPOND_BIN = script;
  });
  afterAll(() => {
    if (saved === undefined) delete process.env.LILYPOND_BIN;
    else process.env.LILYPOND_BIN = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("never-terminating render times out and kills the process tree", { timeout: 30_000 }, async () => {
    const start = Date.now();
    const r = await renderBlock("generic", "c'4", standard);
    expect(r).toEqual({ ok: false, error: "LilyPond timed out after 20 s" });
    expect(Date.now() - start).toBeLessThan(25_000);
    const pid = Number(fs.readFileSync(path.join(dir, "child.pid"), "utf8"));
    expect(() => process.kill(pid, 0)).toThrow();
  });
});
