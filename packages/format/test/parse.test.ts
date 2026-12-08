import { expect, test } from "vitest";
import { parseSong, serializeSong } from "../src/index";

const example = `---
title: Some Song
artist: Someone
tuning: Drop D
tags: [learning, current]
duration: 3:42
youtube: [https://youtu.be/a, https://youtu.be/b]
---

## Structure
Verse / Chorus / Verse / Bridge / Chorus

## Verse
[Am]Lyrics with [G]chords inline

## Intro riff {roles: guitar1, guitar2}
\`\`\`ly guitar
\\relative c' { d4 e f g }
\`\`\`

## Synth line {roles: keys}
\`\`\`ly piano
c4 d e f
\`\`\`

## Notes
Chorus progression: Am G C F
`;

function ok(src: string) {
  const r = parseSong(src);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.song;
}

test("parses the example song", () => {
  const s = ok(example);
  expect(s.meta.title).toBe("Some Song");
  expect(s.meta.artist).toBe("Someone");
  expect(s.meta.tags).toEqual(["learning", "current"]);
  expect(s.meta.duration).toBe(222);
  expect(s.meta.youtube).toHaveLength(2);
  expect(s.meta.archived).toBe(false);
  const riff = s.sections.find((x) => x.title === "Intro riff")!;
  expect(riff.roles).toEqual(["guitar1", "guitar2"]);
  expect(riff.blocks).toHaveLength(1);
  expect(riff.blocks[0]).toMatchObject({ type: "ly", instrument: "guitar" });
});

test("untagged section has empty roles", () => {
  const s = ok(example);
  expect(s.sections.find((x) => x.title === "Verse")!.roles).toEqual([]);
});

test("chord markers make a chords block", () => {
  const s = ok(example);
  const verse = s.sections.find((x) => x.title === "Verse")!;
  expect(verse.blocks[0]).toEqual({
    type: "chords",
    text: "[Am]Lyrics with [G]chords inline",
  });
  const notes = s.sections.find((x) => x.title === "Notes")!;
  expect(notes.blocks[0]!.type).toBe("text");
});

test("defaults when optional header fields are absent", () => {
  const s = ok("---\ntitle: X\n---\n");
  expect(s.meta.tuning.name).toBe("standard");
  expect(s.meta.tags).toEqual([]);
  expect(s.meta.youtube).toEqual([]);
  expect(s.meta.duration).toBeUndefined();
  expect(s.sections).toEqual([]);
});

test("serialize round-trips", () => {
  const s = ok(example);
  expect(ok(serializeSong(s))).toEqual(s);
});

test("missing title is an error on line 1", () => {
  const r = parseSong("---\nartist: A\n---\n");
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.errors[0]!.line).toBe(1);
});

test("a numeric title or artist is read as text", () => {
  const s = ok("---\ntitle: 1979\nartist: 22\n---\n");
  expect(s.meta.title).toBe("1979");
  expect(s.meta.artist).toBe("22");
  expect(ok(serializeSong(s)).meta.title).toBe("1979");
});

test("a title or artist that is not text gets a specific error", () => {
  const msgs = (src: string) => {
    const r = parseSong(src);
    return r.ok ? [] : r.errors.map((e) => e.message);
  };
  expect(msgs("---\ntitle: [a, b]\n---\n")).toEqual(["title must be text"]);
  expect(msgs("---\ntitle: true\n---\n")).toEqual(["title must be text"]);
  expect(msgs("---\ntitle: X\nartist: {a: 1}\n---\n")).toEqual(["artist must be text"]);
  expect(msgs("---\ntitle: ''\n---\n")).toEqual(["Header is missing a title"]);
});

test("an empty artist is no artist", () => {
  expect(ok("---\ntitle: X\nartist:\n---\n").meta.artist).toBeUndefined();
});

test("unclosed ly fence names its start line", () => {
  const r = parseSong("---\ntitle: X\n---\n\n## A\n```ly guitar\nc4 d\n");
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.errors[0]!.line).toBe(6);
});

test("unknown tuning is an error", () => {
  const r = parseSong("---\ntitle: X\ntuning: nonsense\n---\n");
  expect(r.ok).toBe(false);
});

test("headings inside a ly fence are not sections", () => {
  const s = ok("---\ntitle: X\n---\n## A\n```ly\n## not a section\n```\n");
  expect(s.sections).toHaveLength(1);
  expect(s.sections[0]!.blocks[0]).toMatchObject({
    type: "ly",
    instrument: "generic",
  });
});
