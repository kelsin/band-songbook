// Renders user-supplied LilyPond music to SVG.
//
// Two modes. With SONGBOOK_RENDERER_URL set, `renderBlock`/`renderChordDiagram` call the
// isolated renderer service (renderer.ts, a separate container with no secrets, no data
// volume and no network), which accepts FULL LilyPond (Scheme, \include, ...): file and
// network isolation comes from that container, not from this process. Unset (dev, tests,
// single container), they render in-process and `checkSource` below restricts the source
// ("strict mode"), as described next.
//
// Sandbox: LilyPond 2.23.12+ removed `-dsafe` ("Safe mode has been removed"; passing
// it is a fatal error), and any .ly file can run Scheme (`#(system ...)`) or read host
// files (`\include`, `\markup \verbatim-file`). So untrusted source is never handed to
// LilyPond as-is: `checkSource` allows only plain music syntax (no `#`/`$` Scheme, only
// allowlisted `\commands`, balanced braces so it cannot escape its wrapper). The process
// then runs with no shell, a scrubbed env, a fresh temp dir, a 20 s process-group kill,
// capped stdout/stderr and SVG sizes, at most LILYPOND_CONCURRENCY runs at once, and on
// Linux `prlimit` memory/file-size limits. Elsewhere there is no memory cap, so production
// sets LILYPOND_REQUIRE_LIMITS=1 (exactly "1"; any other value is ignored) to refuse to
// render without one. The syntax budgets below only bound worst-case expansion; only
// prlimit (or a container) actually bounds memory.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toLilyPondTuning, type Tuning } from "@songbook/format";
import { rendererFromEnv } from "./config";
import { httpRenderer } from "./rendererClient";

export type RenderResult = { ok: true; staff: string; tab?: string } | { ok: false; error: string };
export type ChordResult = { ok: true; svg: string } | { ok: false; error: string };
export type Instrument = "guitar" | "bass" | "piano" | "generic";

const TIMEOUT_MS = 20_000;
const EXIT_GRACE_MS = 1_000;
const MAX_SVG_BYTES = 5 * 1024 * 1024;
const MAX_LOG_BYTES = 64 * 1024;
const MAX_ERROR_CHARS = 300;

// Input and amplification budget for checkSource. LilyPond memory grows with the expanded
// music length, so every construct that multiplies length is bounded by counting, not by
// tracking structure (structure tracking was bypassed via \alternative).
const MAX_SOURCE_CHARS = 20_000;
/** At most this many `\repeat`s per source. */
const MAX_REPEATS = 4;
/** Cap on each repeat count / multiplier number, and on the sum and the product of all
 *  repeat counts (the product bounds any nesting). */
const MAX_FACTOR = 64;
/** Cap on the sum of all duration multipliers (`*N/M` counts ceil(N/M), at least 1). */
const MAX_MULTIPLIER_SUM = 256;
/** Cap on (repeat product) x (multiplier sum, at least 1). 2048 rather than 4096 so the
 *  64 x 64 case (`\repeat unfold 64 { R1*64 }`, exactly 4096) is rejected. */
const MAX_EXPANSION = 2048;
// Also: multipliers cannot be chained, and `\tuplet n/d` / `\times n/d` may only shrink
// durations (scale <= 1), so nesting them cannot lengthen the music.

const DEFAULT_PRLIMIT = "/usr/bin/prlimit";
const PRLIMIT_ARGS = ["--as=1073741824", "--fsize=10485760", "--core=0"];
const PITCH = /^[A-G][#b]?-?\d$/;

const COMMANDS = new Set(
  [
    "relative fixed absolute transpose time key major minor ionian dorian phrygian lydian",
    "mixolydian aeolian locrian clef bar repeat volta alternative tuplet times partial",
    "grace acciaccatura appoggiatura slashedGrace afterGrace skip tempo mark default",
    "segno coda fine section sectionLabel break noBreak fermata accent staccato",
    "staccatissimo tenuto marcato portato trill prall mordent turn upbow downbow open",
    "stopped snappizzicato harmonic glissando arpeggio breathe p pp ppp mp mf f ff fff sf",
    "sfz fp rfz cresc decresc dim voiceOne voiceTwo voiceThree voiceFour oneVoice stemUp",
    "stemDown stemNeutral slurUp slurDown slurNeutral tieUp tieDown tieNeutral",
    "numericTimeSignature defaultTimeSignature cadenzaOn cadenzaOff autoBeamOn autoBeamOff",
    "improvisationOn improvisationOff deadNote xNote parenthesize laissezVibrer repeatTie",
    "startTrillSpan stopTrillSpan sustainOn sustainOff",
  ]
    .join(" ")
    .split(" "),
);

const WS = "[ \\t\\n]*";
const REPEAT = new RegExp(`^\\\\repeat[ \\t\\n]+[a-z]+[ \\t\\n]+(\\d+)`);
const TUPLET = new RegExp(`^\\\\(tuplet|times)${WS}(\\d+)${WS}/${WS}(\\d+)`);
const MULTIPLIER = new RegExp(`^\\*${WS}(\\d+)(?:${WS}/${WS}(\\d+))?`);
// Every control character except \n and \t (LilyPond also ends comments and lines at
// \r, \f, ...), plus Unicode line/paragraph separators. Rejected, never normalised.
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u2028\u2029]/;

/**
 * Returns an error message if `src` uses anything outside plain music syntax.
 *
 * The scanner must never disagree with LilyPond's lexer about what is code. To keep that
 * tractable it only accepts printable ASCII, \n and \t outside string literals, and it
 * rejects comments (`%` and `%{ %}`) outright: LilyPond ends a line comment at \r as well
 * as \n, and any such mismatch would hide code from this check.
 */
export function checkSource(src: string): string | null {
  if (src.length > MAX_SOURCE_CHARS) return `Source is longer than ${MAX_SOURCE_CHARS} characters`;
  if (CONTROL.test(src)) return "Control characters are not allowed";
  let depth = 0;
  let repeats = 0;
  let repeatSum = 0;
  let repeatProduct = 1;
  let multiplierSum = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === '"') {
      i++;
      while (i < src.length && src[i] !== '"') i += src[i] === "\\" ? 2 : 1;
      if (i >= src.length) return "Unterminated string";
    } else if (c === "%") {
      return "Comments (%) are not allowed";
    } else if (c === "#" || c === "$") {
      return "Scheme code (# or $) is not allowed";
    } else if (c > "~") {
      return "Non-ASCII characters are only allowed inside strings";
    } else if (c === "{") {
      depth++;
    } else if (c === "}") {
      if (--depth < 0) return "Unbalanced braces";
    } else if (c === "*") {
      const m = MULTIPLIER.exec(src.slice(i));
      if (!m) return "* must be followed by a number";
      const den = Number(m[2] ?? 1);
      if (Number(m[1]) > MAX_FACTOR || den > MAX_FACTOR || den < 1) {
        return `Duration multipliers must be at most ${MAX_FACTOR}`;
      }
      multiplierSum += Math.max(1, Math.ceil(Number(m[1]) / den));
      if (multiplierSum > MAX_MULTIPLIER_SUM) {
        return `Duration multipliers must add up to at most ${MAX_MULTIPLIER_SUM}`;
      }
      i += m[0].length;
      if (new RegExp(`^${WS}\\*`).test(src.slice(i))) return "Chained duration multipliers are not allowed";
      i--;
    } else if (c === "\\") {
      const word = /^[A-Za-z]+(?:[-_][A-Za-z]+)*/.exec(src.slice(i + 1))?.[0];
      if (word === "repeat") {
        const m = REPEAT.exec(src.slice(i));
        if (!m) return "\\repeat needs a type and a count";
        const count = Number(m[1]);
        if (count < 1) return "\\repeat count must be at least 1"; // 0 would zero the product
        repeatSum += count;
        repeatProduct *= count;
        if (++repeats > MAX_REPEATS) return `At most ${MAX_REPEATS} \\repeat commands are allowed`;
        if (repeatSum > MAX_FACTOR || repeatProduct > MAX_FACTOR) {
          return `\\repeat counts must add up to and multiply to at most ${MAX_FACTOR}`;
        }
        i += m[0].length - 1;
      } else if (word === "tuplet" || word === "times") {
        const m = TUPLET.exec(src.slice(i));
        if (!m) return `\\${word} needs a fraction`;
        const [n, d] = [Number(m[2]), Number(m[3])];
        const scale = word === "tuplet" ? d / n : n / d;
        if (n < 1 || d < 1 || scale > 1 || n > MAX_FACTOR || d > MAX_FACTOR) {
          return `\\${word} may only shrink durations, with numbers up to ${MAX_FACTOR}`;
        }
        i += m[0].length - 1;
      } else if (word) {
        if (!COMMANDS.has(word)) return `\\${word.slice(0, 40)} is not allowed`;
        i += word.length;
      } else if (/[\\<>!()[\]0-9]/.test(src[i + 1] ?? "")) {
        i++;
      } else {
        return "Unsupported backslash command";
      }
    }
  }
  if (depth !== 0) return "Unbalanced braces";
  if (repeatProduct * Math.max(1, multiplierSum) > MAX_EXPANSION) {
    return `Repeats times duration multipliers must be at most ${MAX_EXPANSION}`;
  }
  return null;
}

function lilyTuning(t: Tuning): string | null {
  if (t.strings.length === 0 || !t.strings.every((s) => PITCH.test(s))) return null;
  // `\set stringTunings = ...` becomes a `\with` property so it covers every voice.
  return toLilyPondTuning(t).replace(/^\\set /, "");
}

const HEADER = `\\version "2.24.0"
\\header { tagline = ##f }
\\paper { indent = 0 }
`;

export function renderBlock(instrument: Instrument, source: string, tuning: Tuning): Promise<RenderResult> {
  const remote = rendererFromEnv();
  return remote ? httpRenderer(remote).block(instrument, source, tuning) : renderBlockLocal(instrument, source, tuning, true);
}

export function renderChordDiagram(chord: string, tuning: Tuning): Promise<ChordResult> {
  const remote = rendererFromEnv();
  return remote ? httpRenderer(remote).chord(chord, tuning) : renderChordLocal(chord, tuning);
}

const STRINGS_AND_COMMENTS = /"(?:[^"\\]|\\.)*"|%\{[\s\S]*?%\}|%[^\n]*/g;
const STAFF_CONTEXT =
  /\\(?:new|context)\s+(?:Staff|PianoStaff|GrandStaff|StaffGroup|TabStaff|ChoirStaff|Lyrics|ChordNames)\b/;

/**
 * Source that declares its own staves (`\new PianoStaff << ... >>`) must not be wrapped in
 * a Staff. Voices and the like inside a normal staff do not count; strings and comments are ignored.
 */
export const declaresStaff = (source: string): boolean => STAFF_CONTEXT.test(source.replace(STRINGS_AND_COMMENTS, " "));

/**
 * Renders in this process. `strict` applies `checkSource`; the renderer service passes
 * false and relies on its container for isolation (Scheme and \include can read any file
 * this process can, so never call it unstrict outside a container with nothing to steal).
 */
export async function renderBlockLocal(
  instrument: Instrument,
  source: string,
  tuning: Tuning,
  strict: boolean,
): Promise<RenderResult> {
  const bad = strict ? checkSource(source) : null;
  if (bad) return { ok: false, error: bad };
  const withTab = instrument === "guitar" || instrument === "bass";
  const tunings = withTab ? lilyTuning(tuning) : "";
  if (tunings === null) return { ok: false, error: "Invalid tuning" };

  let ly = `${HEADER}music = {\n${source}\n}\n`;
  // Explicit staves go in as they are and get no tab.
  const explicit = !strict && declaresStaff(source);
  const staff = explicit ? "\\music" : "\\new Staff \\music";
  ly += `\\book { \\bookOutputSuffix "staff" \\score { ${staff} \\layout {} } }\n`;
  if (withTab && !explicit) {
    ly += `\\book { \\bookOutputSuffix "tab" \\score { \\new TabStaff \\with { ${tunings} } \\music \\layout {} } }\n`;
  }
  const r = await runLilyPond(ly, withTab && !explicit ? ["staff", "tab"] : ["staff"]);
  if (!r.ok) return r;
  return withTab && !explicit ? { ok: true, staff: r.svgs[0]!, tab: r.svgs[1]! } : { ok: true, staff: r.svgs[0]! };
}

const CHORD = /^([A-G])([#b]?)(m7b5|maj7|maj9|7sus4|add9|dim7|sus2|sus4|aug|dim|m7|m9|m6|m|6|7|9|11|13)?(?:\/([A-G])([#b]?))?$/;
const QUALITY: Record<string, string> = {
  m: "m", m7: "m7", m9: "m9", m6: "m6", m7b5: "m7.5-", maj7: "maj7", maj9: "maj9",
  dim: "dim", dim7: "dim7", aug: "aug", sus2: "sus2", sus4: "sus4", "7sus4": "7sus4",
  add9: "9^7", "6": "6", "7": "7", "9": "9", "11": "11", "13": "13",
};
const lilyNote = (letter: string, acc: string) =>
  letter.toLowerCase() + (acc === "#" ? "is" : acc === "b" ? "es" : "");

export async function renderChordLocal(chord: string, tuning: Tuning): Promise<ChordResult> {
  const m = CHORD.exec(chord);
  if (!m) return { ok: false, error: "Unsupported chord name" };
  const tunings = lilyTuning(tuning);
  if (tunings === null) return { ok: false, error: "Invalid tuning" };
  const [, root = "", acc = "", quality, bass, bassAcc = ""] = m;
  const lilyChord =
    lilyNote(root, acc) + (quality ? `:${QUALITY[quality]}` : "") + (bass ? `/${lilyNote(bass, bassAcc)}` : "");

  const ly = `${HEADER}\\include "predefined-guitar-fretboards.ly"
\\score { \\new FretBoards \\with { ${tunings} } \\chordmode { ${lilyChord} } \\layout {} }
`;
  const r = await runLilyPond(ly, [null], true);
  return r.ok ? { ok: true, svg: r.svgs[0]! } : r;
}

type RunResult = { ok: true; svgs: string[] } | { ok: false; error: string };

/** Benign warning: `-dcrop` also asks for PNGs, which the SVG backend skips. */
const IGNORED_WARNING = /ignoring unsupported formats/;

let active = 0;
const waiting: (() => void)[] = [];

let sweeping = false;
const killAll = () => {
  // Every other process of this uid except PID 1 (tini) and this one.
  try {
    process.kill(-1, "SIGKILL");
  } catch {
    // nothing left to kill
  }
};
let sweep = killAll;

/**
 * For the renderer service only: render one at a time and, after each run, kill every other
 * process of this uid. A render can start processes that outlive it (Scheme `system`,
 * setsid) and would otherwise tamper with later renders' temp files or burn CPU. It would
 * kill unrelated processes anywhere else, so never enable it outside the renderer container.
 * `kill` is replaceable for tests.
 */
export function enableSweepAfterRun(kill: () => void = killAll): () => void {
  sweeping = true;
  sweep = kill;
  return () => {
    sweeping = false;
    sweep = killAll;
  };
}

/** Runs `fn` once fewer than LILYPOND_CONCURRENCY (default 2; 1 when sweeping) LilyPond runs are active. */
async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  const limit = sweeping ? 1 : Math.max(1, Math.floor(Number(process.env.LILYPOND_CONCURRENCY)) || 2);
  if (active < limit) active++;
  else await new Promise<void>((resolve) => waiting.push(resolve)); // slot handed over
  try {
    return await fn();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

/** prlimit path (LILYPOND_PRLIMIT overrides it) if memory limits can be applied, else null. */
function prlimitPath(): string | null {
  const p = process.env.LILYPOND_PRLIMIT ?? DEFAULT_PRLIMIT;
  return process.platform === "linux" && fs.existsSync(p) ? p : null;
}

/** Whether LILYPOND_REQUIRE_LIMITS=1 is set and which prlimit (if any) renders will run under. */
export function lilypondLimits(): { required: boolean; prlimit: string | null } {
  return { required: process.env.LILYPOND_REQUIRE_LIMITS === "1", prlimit: prlimitPath() };
}

function runLilyPond(ly: string, suffixes: (string | null)[], failOnWarning = false): Promise<RunResult> {
  // LILYPOND_REQUIRE_LIMITS=1 (production) fails closed when memory limits are unavailable.
  if (process.env.LILYPOND_REQUIRE_LIMITS === "1" && !prlimitPath()) {
    return Promise.resolve({ ok: false, error: "memory limits unavailable" });
  }
  return withSlot(async () => {
    try {
      return await runLilyPondNow(ly, suffixes, failOnWarning);
    } finally {
      if (sweeping) sweep();
    }
  });
}

async function runLilyPondNow(
  ly: string,
  suffixes: (string | null)[],
  failOnWarning: boolean,
): Promise<RunResult> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "lilypond-"));
  try {
    await fs.promises.writeFile(path.join(dir, "in.ly"), ly);
    const bin = process.env.LILYPOND_BIN ?? "lilypond";
    const lyArgs = ["--svg", "-dcrop", "-dno-print-pages", "-dno-point-and-click", "-o", "out", "in.ly"];
    const prlimit = prlimitPath();
    const [cmd, args] = prlimit ? [prlimit, [...PRLIMIT_ARGS, "--", bin, ...lyArgs]] : [bin, lyArgs];

    const { code, signal, stderr, timedOut } = await run(cmd, args, dir);
    const clean = (s: string) => s.split(dir + path.sep).join("").split(dir).join("");
    if (timedOut) return { ok: false, error: `LilyPond timed out after ${TIMEOUT_MS / 1000} s` };
    if (signal) return { ok: false, error: "LilyPond was stopped: memory or file size limit exceeded" };
    const problems = clean(stderr)
      .split("\n")
      .filter((l) => /error|warning/i.test(l) && !IGNORED_WARNING.test(l));
    if (code !== 0 || (failOnWarning && problems.length > 0)) {
      const msg = problems.join("\n") || `LilyPond failed (exit ${code})`;
      return { ok: false, error: msg.slice(0, MAX_ERROR_CHARS) };
    }

    const svgs: string[] = [];
    for (const suffix of suffixes) {
      const file = path.join(dir, suffix ? `out-${suffix}.cropped.svg` : "out.cropped.svg");
      const size = await fs.promises.stat(file).then((s) => s.size, () => -1);
      if (size < 0) return { ok: false, error: "LilyPond produced no output" };
      if (size > MAX_SVG_BYTES) return { ok: false, error: "Rendered output is too large" };
      svgs.push(await fs.promises.readFile(file, "utf8"));
    }
    return { ok: true, svgs };
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

function run(
  cmd: string,
  args: string[],
  cwd: string,
): Promise<{ code: number | null; signal: string | null; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: cwd, LANG: process.env.LANG ?? "C.UTF-8" },
    });
    let log = "";
    const capture = (chunk: Buffer) => {
      if (log.length < MAX_LOG_BYTES) log += chunk.toString("utf8").slice(0, MAX_LOG_BYTES - log.length);
    };
    child.stdout.on("data", capture);
    child.stderr.on("data", capture);
    const killGroup = () => {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        // group already gone
      }
    };

    let timedOut = false;
    let settled = false;
    let grace: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, TIMEOUT_MS);
    const finish = (code: number | null, signal: string | null, stderr = log) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ code, signal, stderr, timedOut });
    };
    child.on("error", (e) => {
      finish(null, null, `error: could not start LilyPond (${(e as NodeJS.ErrnoException).code})`);
    });
    // `close` waits for stdout/stderr to end, which never happens if a process that left
    // the group still holds them. So once LilyPond exits, kill whatever is left in its
    // group and stop waiting for the pipes after a short grace period.
    child.on("exit", (code, signal) => {
      killGroup();
      grace = setTimeout(() => finish(code, signal), EXIT_GRACE_MS);
    });
    child.on("close", (code, signal) => finish(code, signal));
  });
}
