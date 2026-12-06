// Renders user-supplied LilyPond music to SVG.
//
// Sandbox: LilyPond 2.23.12+ removed `-dsafe` ("Safe mode has been removed"; passing
// it is a fatal error), and any .ly file can run Scheme (`#(system ...)`) or read host
// files (`\include`, `\markup \verbatim-file`). So untrusted source is never handed to
// LilyPond as-is: `checkSource` allows only plain music syntax (no `#`/`$` Scheme, only
// allowlisted `\commands`, balanced braces so it cannot escape its wrapper). The process
// then runs with no shell, a scrubbed env, a fresh temp dir, a 20 s process-group kill,
// capped stdout/stderr and SVG sizes, and on Linux `prlimit` memory/file-size limits.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toLilyPondTuning, type Tuning } from "@songbook/format";

export type RenderResult = { ok: true; staff: string; tab?: string } | { ok: false; error: string };
export type ChordResult = { ok: true; svg: string } | { ok: false; error: string };
export type Instrument = "guitar" | "bass" | "piano" | "generic";

const TIMEOUT_MS = 20_000;
const MAX_SVG_BYTES = 5 * 1024 * 1024;
const MAX_LOG_BYTES = 64 * 1024;
const MAX_ERROR_CHARS = 300;
const PRLIMIT = "/usr/bin/prlimit";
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

/** Returns an error message if `src` uses anything outside plain music syntax. */
export function checkSource(src: string): string | null {
  let depth = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === "%") {
      if (src[i + 1] === "{") {
        const end = src.indexOf("%}", i + 2);
        if (end < 0) return "Unterminated block comment";
        i = end + 1;
      } else {
        const end = src.indexOf("\n", i);
        i = end < 0 ? src.length : end;
      }
    } else if (c === '"') {
      i++;
      while (i < src.length && src[i] !== '"') i += src[i] === "\\" ? 2 : 1;
      if (i >= src.length) return "Unterminated string";
    } else if (c === "#" || c === "$") {
      return "Scheme code (# or $) is not allowed";
    } else if (c === "{") {
      depth++;
    } else if (c === "}") {
      if (--depth < 0) return "Unbalanced braces";
    } else if (c === "\\") {
      const word = /^[A-Za-z]+(?:[-_][A-Za-z]+)*/.exec(src.slice(i + 1))?.[0];
      if (word) {
        if (!COMMANDS.has(word)) return `\\${word.slice(0, 40)} is not allowed`;
        i += word.length;
      } else if (/[\\<>!()[\]0-9]/.test(src[i + 1] ?? "")) {
        i++;
      } else {
        return "Unsupported backslash command";
      }
    }
  }
  return depth === 0 ? null : "Unbalanced braces";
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

export async function renderBlock(
  instrument: Instrument,
  source: string,
  tuning: Tuning,
): Promise<RenderResult> {
  const bad = checkSource(source);
  if (bad) return { ok: false, error: bad };
  const withTab = instrument === "guitar" || instrument === "bass";
  const tunings = withTab ? lilyTuning(tuning) : "";
  if (tunings === null) return { ok: false, error: "Invalid tuning" };

  let ly = `${HEADER}music = {\n${source}\n}\n`;
  ly += `\\book { \\bookOutputSuffix "staff" \\score { \\new Staff \\music \\layout {} } }\n`;
  if (withTab) {
    ly += `\\book { \\bookOutputSuffix "tab" \\score { \\new TabStaff \\with { ${tunings} } \\music \\layout {} } }\n`;
  }
  const r = await runLilyPond(ly, withTab ? ["staff", "tab"] : ["staff"]);
  if (!r.ok) return r;
  return withTab ? { ok: true, staff: r.svgs[0]!, tab: r.svgs[1]! } : { ok: true, staff: r.svgs[0]! };
}

const CHORD = /^([A-G])([#b]?)(m7b5|maj7|maj9|7sus4|add9|dim7|sus2|sus4|aug|dim|m7|m9|m6|m|6|7|9|11|13)?(?:\/([A-G])([#b]?))?$/;
const QUALITY: Record<string, string> = {
  m: "m", m7: "m7", m9: "m9", m6: "m6", m7b5: "m7.5-", maj7: "maj7", maj9: "maj9",
  dim: "dim", dim7: "dim7", aug: "aug", sus2: "sus2", sus4: "sus4", "7sus4": "7sus4",
  add9: "9^7", "6": "6", "7": "7", "9": "9", "11": "11", "13": "13",
};
const lilyNote = (letter: string, acc: string) =>
  letter.toLowerCase() + (acc === "#" ? "is" : acc === "b" ? "es" : "");

export async function renderChordDiagram(chord: string, tuning: Tuning): Promise<ChordResult> {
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

async function runLilyPond(
  ly: string,
  suffixes: (string | null)[],
  failOnWarning = false,
): Promise<RunResult> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "lilypond-"));
  try {
    await fs.promises.writeFile(path.join(dir, "in.ly"), ly);
    const bin = process.env.LILYPOND_BIN ?? "lilypond";
    const lyArgs = ["--svg", "-dcrop", "-dno-print-pages", "-dno-point-and-click", "-o", "out", "in.ly"];
    const useLimit = process.platform === "linux" && fs.existsSync(PRLIMIT);
    const [cmd, args] = useLimit ? [PRLIMIT, [...PRLIMIT_ARGS, "--", bin, ...lyArgs]] : [bin, lyArgs];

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
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        // already exited
      }
    }, TIMEOUT_MS);
    child.on("error", (e) => {
      clearTimeout(timer);
      const msg = `error: could not start LilyPond (${(e as NodeJS.ErrnoException).code})`;
      resolve({ code: null, signal: null, stderr: msg, timedOut });
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stderr: log, timedOut });
    });
  });
}
