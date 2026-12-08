import { expect, test } from "vitest";
import { parseTuning, sameTuning, toLilyPondTuning } from "../src/tuning";

test("preset name, case and separator insensitive", () => {
  expect(parseTuning("Drop D").strings).toEqual(["D2", "A2", "D3", "G3", "B3", "E4"]);
  expect(parseTuning("drop-d").name).toBe("drop-d");
  expect(parseTuning("Half Step Down").strings[0]).toBe("Eb2");
});

test("pitch list equals preset", () => {
  expect(sameTuning(parseTuning("D2 A2 D3 G3 B3 E4"), parseTuning("drop d"))).toBe(true);
  expect(parseTuning("D2 A2 D3 G3 B3 E4").name).toBe("D2 A2 D3 G3 B3 E4");
});

test("standard differs from drop-d", () => {
  expect(sameTuning(parseTuning("standard"), parseTuning("drop-d"))).toBe(false);
});

test("bass pitch list", () => {
  expect(parseTuning("E1 A1 D2 G2").strings).toHaveLength(4);
});

test("invalid throws", () => {
  expect(() => parseTuning("nonsense")).toThrow(Error);
  expect(() => parseTuning("")).toThrow(Error);
  expect(() => parseTuning("H2 A2")).toThrow(Error);
});

test("lilypond", () => {
  const ly = toLilyPondTuning(parseTuning("drop-d"));
  expect(ly).toBe("\\set stringTunings = \\stringTuning <d, a, d g b e'>");
  expect(toLilyPondTuning(parseTuning("half-step-down"))).toContain("<ees, aes, des ges bes ees'>");
  expect(toLilyPondTuning(parseTuning("C#3 F#3"))).toContain("<cis fis>");
});
