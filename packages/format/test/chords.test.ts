import { expect, test } from "vitest";
import { extractChords, parseTuning, type Song } from "../src/index";

test("unique chords in first-appearance order, chords blocks only", () => {
  const song: Song = {
    meta: { title: "t", tuning: parseTuning("standard"), tags: [], archived: false, youtube: [] },
    sections: [
      {
        title: "V",
        roles: [],
        blocks: [
          { type: "text", text: "[Zz]ignored" },
          { type: "chords", text: "[Am]x [G]y [Am]z" },
        ],
      },
    ],
  };
  expect(extractChords(song)).toEqual(["Am", "G"]);
});
