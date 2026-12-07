import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseTuning } from "@songbook/format";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { checkSource, declaresStaff, enableSweepAfterRun, renderBlock, renderBlockLocal, renderChordDiagram } from "../src/lilypond";

const bin = process.env.LILYPOND_BIN ?? "lilypond";
const lilypondAvailable = spawnSync(bin, ["--version"]).status === 0;
const standard = parseTuning("standard");
const dropD = parseTuning("drop-d");

if (!lilypondAvailable) {
  console.warn(
    `[lilypond.test] '${bin}' not found: skipping rendering tests (set LILYPOND_BIN or run packages/server/scripts/test-in-docker.sh)`,
  );
}

// 32 bars: 4-bar rest intro, an 8-bar verse played twice, a few 2-bar rests, chorus.
const TYPICAL_SONG = `\\relative c' {
  \\time 4/4 \\key g \\major
  R1*4
  \\repeat unfold 2 { g4 a b d | e2 d | c4 b a g | a1 | g4 a b d | e2 g | fis4 e d c | d1 }
  R1*2
  b4 c d e | d2 c | b4 a g a | b1 | c4 d e g | fis2 e | d4 c b a | g1 r1*2
  \\bar "|."
}`;

/** Points LILYPOND_BIN at a shell script for the tests in the current describe block. */
function useFakeLilypond(script: (dir: string) => string): { dir: () => string } {
  let dir = "";
  let saved: string | undefined;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-lilypond-"));
    const bin = path.join(dir, "lilypond");
    fs.writeFileSync(bin, `#!/bin/sh\n${script(dir)}\n`, { mode: 0o755 });
    saved = process.env.LILYPOND_BIN;
    process.env.LILYPOND_BIN = bin;
  });
  afterAll(() => {
    if (saved === undefined) delete process.env.LILYPOND_BIN;
    else process.env.LILYPOND_BIN = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir: () => dir };
}

// Inputs that once slipped past checkSource or could desync it from LilyPond's lexer.
// The fake LilyPond writes a marker file, so these prove nothing is ever spawned.
describe("validator bypasses never reach LilyPond", () => {
  const fake = useFakeLilypond((dir) => `touch ${dir}/ran`);
  const ran = () => path.join(fake.dir(), "ran");

  test("the marker works for valid input", async () => {
    await renderBlock("generic", "c'4", standard);
    expect(fs.existsSync(ran())).toBe(true);
    fs.rmSync(ran());
  });

  test.each([
    ["CR ends a % comment in LilyPond", `c'4 %\r#(system "echo PWNED > /tmp/pwned")`],
    ["CR comment then Scheme", `%\r#(system "id")`],
    ["CR comment closes the wrapper", `c'4 %\r} \\score { { c } } music = {`],
    ["lone CR inside a comment", `c'4 % note\r\\include "/etc/passwd"\n`],
    ["CRLF line ending", "c'4\r\nd'4"],
    ["bare CR", "c'4\rd'4"],
    ["NUL", "c'4\u0000d'4"],
    ["form feed", "c'4\fd'4"],
    ["vertical tab", "c'4\vd'4"],
    ["U+0085 next line", "c'4\u0085d'4"],
    ["U+2028 line separator", "c'4\u2028d'4"],
    ["U+2029 paragraph separator", "c'4\u2029d'4"],
    ["control char inside a string", `c'4^"a\rb"`],
    ["non-ASCII after a backslash", "\\relative\u00e9 c' { c }"],
    ["non-ASCII outside a string", "c'4 \u00e9"],
    ["% line comment", "c'4 % note\n"],
    ["%{ block comment %}", "%{ x %} c'4"],
  ])("%s", async (_name, src) => {
    fs.rmSync("/tmp/pwned", { force: true });
    const r = await renderBlock("guitar", src, standard);
    expect(r.ok).toBe(false);
    expect(checkSource(src)).not.toBeNull();
    expect(fs.existsSync(ran())).toBe(false);
    expect(fs.existsSync("/tmp/pwned")).toBe(false);
  });

  test("non-ASCII inside a string is allowed", () => {
    expect(checkSource(`c'4^"café"`)).toBeNull();
  });

  test("source longer than 20000 characters is rejected", async () => {
    const r = await renderBlock("generic", "c'4 ".repeat(5001), standard);
    expect(r).toEqual({ ok: false, error: "Source is longer than 20000 characters" });
    expect(fs.existsSync(ran())).toBe(false);
  });
});

// Constructs that multiply music length (LilyPond memory grows with it) are bounded by
// counting. Rejections go through renderBlock with the marker binary: nothing may spawn.
describe("amplification limits", () => {
  const fake = useFakeLilypond((dir) => `touch ${dir}/ran`);
  const ran = () => path.join(fake.dir(), "ran");
  beforeEach(() => fs.rmSync(ran(), { force: true })); // one spawn must not fail later tests

  test.each([
    // \alternative nesting that bypassed the old structure tracking (64^4)
    `\\repeat unfold 64 c'4 \\alternative { { \\repeat unfold 64 d'4 \\alternative { { \\repeat unfold 64 e'4 \\alternative { { \\repeat unfold 64 f'4 } } } } } }`,
    `\\repeat unfold 8 c'4 \\alternative { { \\repeat unfold 16 d'4 } }`,
    `\\repeat volta 2 c'4 \\alternative { { \\repeat unfold 33 d'4 } { e'4 } }`,
    `\\repeat unfold 16 { \\repeat unfold 8 { c'4 } }`,
    `\\repeat unfold 32 { c'4 } \\repeat unfold 33 { d'4 }`,
    `\\repeat unfold 2 c'4 \\repeat unfold 2 c'4 \\repeat unfold 2 c'4 \\repeat unfold 2 c'4 \\repeat unfold 2 c'4`,
    `\\repeat unfold 0 c'4 \\repeat unfold 32 { \\repeat unfold 32 { c'4 } }`,
    `\\repeat unfold 65 { c'4 }`,
    `\\repeat volta 1000 { c'4 }`,
    `\\repeat unfold { c'4 }`,
    `c'1*100000`,
    `R1*100000`,
    `R1 * 100000`,
    `R1*65`,
    `R1*64/65`,
    `R1*2/0`,
    `R1*64*64`,
    `R1*64 *64`,
    `c'1*`,
    `\\tuplet 1/64 { c'1 }`,
    `\\tuplet 2/3 { c'4 d' }`,
    `\\times 64/1 { c'1 }`,
    `\\tuplet 3/0 { c'4 }`,
    `\\tuplet { c'4 }`,
  ])("rejects %s", async (src) => {
    const r = await renderBlock("guitar", src, standard);
    expect(r.ok).toBe(false);
    expect(fs.existsSync(ran())).toBe(false);
  });

  test.each([
    ["3166 x R1*64 (multiplier sum)", "R1*64 ".repeat(3166)],
    ["repeat 64 of 3000 x R1*64", `\\repeat unfold 64 { ${"R1*64 ".repeat(3000)}}`],
    ["repeat 64 of R1*64 (expansion 4096 x 64)", `\\repeat unfold 64 { R1*64 }`],
    ["5 x R1*64 (sum 320)", "R1*64 ".repeat(5)],
    ["two repeat 8 with R1*64 (expansion 64 x 129)", `\\repeat unfold 8 { R1*64 R1*1 } \\repeat unfold 8 { R1*64 }`],
  ])("rejects total expansion: %s", async (_name, src) => {
    const r = await renderBlock("guitar", src, standard);
    expect(r.ok).toBe(false);
    expect(checkSource(src)).toMatch(/at most (256|2048)/);
    expect(fs.existsSync(ran())).toBe(false);
  });

  test("a typical song is within budget", () => {
    expect(checkSource(TYPICAL_SONG)).toBeNull();
  });

  test.each([
    `\\repeat unfold 64 { c'4 }`,
    `\\repeat unfold 8 { \\repeat unfold 8 { c'4 } }`,
    `\\repeat volta 2 { c'4 } \\alternative { { d'4 } { e'4 } }`,
    `\\repeat unfold 2 { c'4 } \\repeat percent 2 { d'4 }`,
    `\\repeat volta 2 { \\repeat unfold 4 { c'8 } }`,
    `\\repeat tremolo 8 c'16`,
    `R1*64`,
    `c'1*3/2`,
    `s1*0`,
    `\\tuplet 3/2 { c'8 d' e' }`,
    `\\times 2/3 { c'8 d' e' }`,
  ])("allows %s", (src) => {
    expect(checkSource(src)).toBeNull();
  });
});

describe("LILYPOND_REQUIRE_LIMITS", () => {
  const fake = useFakeLilypond((dir) => `touch ${dir}/ran`);
  const ran = () => path.join(fake.dir(), "ran");
  const withEnv = async (env: Record<string, string>, fn: () => Promise<void>) => {
    const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
    Object.assign(process.env, env);
    try {
      await fn();
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      fs.rmSync(ran(), { force: true });
    }
  };

  test("fails closed without spawning when memory limits are unavailable", async () => {
    await withEnv({ LILYPOND_REQUIRE_LIMITS: "1", LILYPOND_PRLIMIT: "/nonexistent/prlimit" }, async () => {
      expect(await renderBlock("guitar", "c'4", standard)).toEqual({ ok: false, error: "memory limits unavailable" });
      expect(await renderChordDiagram("Am", standard)).toEqual({ ok: false, error: "memory limits unavailable" });
      expect(fs.existsSync(ran())).toBe(false);
    });
  });

  test("unset keeps rendering without limits (dev)", async () => {
    await withEnv({ LILYPOND_PRLIMIT: "/nonexistent/prlimit" }, async () => {
      await renderBlock("generic", "c'4", standard);
      expect(fs.existsSync(ran())).toBe(true);
    });
  });

  test.skipIf(process.platform !== "linux" || !fs.existsSync("/usr/bin/prlimit"))(
    "renders under prlimit when limits are available",
    async () => {
      await withEnv({ LILYPOND_REQUIRE_LIMITS: "1" }, async () => {
        await renderBlock("generic", "c'4", standard);
        expect(fs.existsSync(ran())).toBe(true);
      });
    },
  );
});

describe("concurrency limit", () => {
  const fake = useFakeLilypond((dir) => `echo + >> ${dir}/log; sleep 0.3; echo - >> ${dir}/log`);
  const maxConcurrent = () => {
    let now = 0;
    let max = 0;
    for (const c of fs.readFileSync(path.join(fake.dir(), "log"), "utf8").split("\n")) {
      if (c === "+") max = Math.max(max, ++now);
      if (c === "-") now--;
    }
    fs.rmSync(path.join(fake.dir(), "log"));
    return max;
  };

  test("runs at most 2 LilyPond processes at once by default", async () => {
    await Promise.all(Array.from({ length: 6 }, () => renderBlock("generic", "c'4", standard)));
    expect(maxConcurrent()).toBe(2);
  });

  test("LILYPOND_CONCURRENCY changes the limit", async () => {
    process.env.LILYPOND_CONCURRENCY = "3";
    try {
      await Promise.all(Array.from({ length: 6 }, () => renderBlock("generic", "c'4", standard)));
    } finally {
      delete process.env.LILYPOND_CONCURRENCY;
    }
    expect(maxConcurrent()).toBe(3);
  });
});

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

  test("constructs allowed by the amplification limits compile", async () => {
    const src = `\\repeat volta 2 { c'4 d' e' f' } \\alternative { { g'1 } { a'1 } } R1*2 c'1*3/2 s1*0 \\tuplet 3/2 { c'8 d' e' } \\times 2/3 { c'8 d' e' } r2 \\repeat unfold 4 { \\repeat unfold 8 { c'16 } }`;
    expect(checkSource(src)).toBeNull();
    const r = await renderBlock("guitar", src, standard);
    expect(r).toMatchObject({ ok: true });
  });

  test("a typical song renders", async () => {
    expect(await renderBlock("guitar", TYPICAL_SONG, standard)).toMatchObject({ ok: true });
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

  // The largest expansion checkSource allows (64 x a ~20000-char body). Under prlimit
  // this either hits the 20 s timeout or the memory cap first.
  test("largest allowed repeat is stopped by time or memory limits", { timeout: 30_000 }, async () => {
    const src = `\\repeat unfold 64 { ${"c'4 ".repeat(4990)}}`;
    expect(checkSource(src)).toBeNull();
    const start = Date.now();
    const r = await renderBlock("generic", src, standard);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/timed out|limit exceeded/);
    expect(Date.now() - start).toBeLessThan(25_000);
  });
});

// A process that escapes the group with setsid() and keeps stdout/stderr open must not
// hang the render or leak the temp dir.
// The script waits for the setsid() so the group kill on exit cannot race it.
const escape = (dir: string) =>
  `perl -MPOSIX -e 'setsid(); open(F, ">", $ARGV[0]); close(F); sleep 1000' ${dir}/escaped.ready &`;

// What the renderer service does: full LilyPond, no allowlist (isolation is the container's job).
describe.skipIf(!lilypondAvailable)("renderer mode renders full LilyPond", () => {
  test("PianoStaff with two staves", async () => {
    const r = await renderBlockLocal(
      "piano",
      `\\new PianoStaff << \\new Staff { c'4 } \\new Staff { \\clef bass c4 } >>`,
      standard,
      false,
    );
    expect(r).toMatchObject({ ok: true });
    if (r.ok) expect(r.staff).toContain("<svg");
  });

  test("\\override", async () => {
    const r = await renderBlockLocal("generic", `\\override Staff.TimeSignature.stencil = ##f c'4`, standard, false);
    expect(r).toMatchObject({ ok: true });
  });

  test("strict mode still rejects both", async () => {
    expect((await renderBlockLocal("piano", `\\new PianoStaff << >>`, standard, true)).ok).toBe(false);
    expect((await renderBlockLocal("generic", `\\override Staff.TimeSignature.stencil = ##f c'4`, standard, true)).ok).toBe(false);
  });
});

describe("declaresStaff", () => {
  test("staff-level contexts count", () => {
    expect(declaresStaff(`\\new PianoStaff << \\new Staff { c4 } >>`)).toBe(true);
    expect(declaresStaff(`\\new Lyrics \\lyricmode { a }`)).toBe(true);
    expect(declaresStaff(`\\context ChordNames { c }`)).toBe(true);
  });
  test("voices, strings and comments do not", () => {
    expect(declaresStaff(`<< \\new Voice { c4 } \\new Voice { e4 } >>`)).toBe(false);
    expect(declaresStaff(`c4^"\\new Staff" % \\new Staff\nd4`)).toBe(false);
    expect(declaresStaff(`%{ \\new Staff %} c4`)).toBe(false);
  });
});

describe.skipIf(!lilypondAvailable)("renderer mode keeps the tab for voices", () => {
  test("guitar with two Voice contexts still gets a tab", async () => {
    const r = await renderBlockLocal("guitar", `<< \\new Voice { c'4 d'4 } \\new Voice { e4 f4 } >>`, standard, false);
    expect(r).toMatchObject({ ok: true });
    if (r.ok) expect(r.tab).toContain("<svg");
  });
});

// Real sweeping (kill -1) is checked in e2e/run.sh inside the renderer container: here it
// would kill the test runner. These tests check it is called, and only when enabled.
describe("sweep after run", () => {
  const fake = useFakeLilypond(() => "exit 1");
  test("runs after every render, success or not, one at a time", async () => {
    let calls = 0;
    const disable = enableSweepAfterRun(() => void calls++);
    try {
      await Promise.all([renderBlock("generic", "c'4", standard), renderBlock("generic", "d'4", standard)]);
    } finally {
      disable();
    }
    expect(calls).toBe(2);
    expect(fake.dir()).toBeTruthy();
  });
});

describe("process cleanup", () => {
  const fake = useFakeLilypond((dir) =>
    [
      `pwd > ${dir}/cwd`,
      escape(dir),
      `echo $! > ${dir}/escaped.pid`,
      `while [ ! -e ${dir}/escaped.ready ]; do sleep 0.05; done`,
      `if [ -e ${dir}/hang ]; then sleep 1000 & echo $! > ${dir}/child.pid; wait; fi`,
    ].join("\n"),
  );
  const read = (name: string) => fs.readFileSync(path.join(fake.dir(), name), "utf8").trim();
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  afterAll(() => {
    try {
      process.kill(Number(read("escaped.pid")), "SIGKILL");
    } catch {
      // already gone
    }
  });

  test("an escaped child holding the pipes does not hang the render", { timeout: 10_000 }, async () => {
    const start = Date.now();
    const r = await renderBlock("generic", "c'4", standard);
    expect(r.ok).toBe(false);
    expect(Date.now() - start).toBeLessThan(5_000);
    expect(alive(Number(read("escaped.pid")))).toBe(true); // it really escaped
    expect(fs.existsSync(read("cwd"))).toBe(false);
    process.kill(Number(read("escaped.pid")), "SIGKILL");
  });

  test("never-terminating render times out and kills the process tree", { timeout: 30_000 }, async () => {
    fs.writeFileSync(path.join(fake.dir(), "hang"), "");
    const start = Date.now();
    const r = await renderBlock("generic", "c'4", standard);
    expect(r).toEqual({ ok: false, error: "LilyPond timed out after 20 s" });
    expect(Date.now() - start).toBeLessThan(25_000);
    expect(alive(Number(read("child.pid")))).toBe(false);
    expect(fs.existsSync(read("cwd"))).toBe(false);
  });
});
