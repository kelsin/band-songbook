export type Tuning = { name: string; strings: string[] };

const PRESETS: Record<string, string[]> = {
  standard: ["E2", "A2", "D3", "G3", "B3", "E4"],
  "drop-d": ["D2", "A2", "D3", "G3", "B3", "E4"],
  dadgad: ["D2", "A2", "D3", "G3", "A3", "D4"],
  "open-g": ["D2", "G2", "D3", "G3", "B3", "D4"],
  "half-step-down": ["Eb2", "Ab2", "Db3", "Gb3", "Bb3", "Eb4"],
};

const PITCH = /^([A-G])([#b]?)(-?\d)$/;

export function parseTuning(input: string): Tuning {
  const text = input.trim();
  const key = text.toLowerCase().replace(/\s+/g, "-");
  if (Object.hasOwn(PRESETS, key)) return { name: key, strings: [...PRESETS[key]!] };
  const strings = text.split(/\s+/);
  if (!text || !strings.every((s) => PITCH.test(s))) {
    throw new Error(`Unknown tuning: ${input}`);
  }
  return { name: strings.join(" "), strings };
}

export function sameTuning(a: Tuning, b: Tuning): boolean {
  return a.strings.length === b.strings.length && a.strings.every((s, i) => s === b.strings[i]);
}

function lilyPitch(p: string): string {
  const [, letter = "", acc, oct = "0"] = PITCH.exec(p)!;
  const name = letter.toLowerCase() + (acc === "#" ? "is" : acc === "b" ? "es" : "");
  const n = Number(oct) - 3;
  return name + (n > 0 ? "'".repeat(n) : ",".repeat(-n));
}

export function toLilyPondTuning(t: Tuning): string {
  return `\\set stringTunings = \\stringTuning <${t.strings.map(lilyPitch).join(" ")}>`;
}
