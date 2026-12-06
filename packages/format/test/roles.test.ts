import { expect, test } from "vitest";
import { visibleSections, parseTuning, type Song } from "../src/index";

const song: Song = {
  meta: { title: "t", tuning: parseTuning("standard"), tags: [], archived: false, youtube: [] },
  sections: [
    { title: "Verse", roles: [], blocks: [] },
    { title: "G2", roles: ["guitar2"], blocks: [] },
    { title: "Drums", roles: ["drums"], blocks: [] },
    { title: "Voc", roles: ["vocals"], blocks: [] },
  ],
};
const titles = (s: ReturnType<typeof visibleSections>) => s.map((x) => x.title);

test("untagged always visible; filters by role", () => {
  expect(titles(visibleSections(song, ["guitar2"]))).toEqual(["Verse", "G2"]);
});
test("union of roles", () => {
  expect(titles(visibleSections(song, ["guitar2", "vocals"]))).toEqual(["Verse", "G2", "Voc"]);
});
test("all shows everything", () => {
  expect(visibleSections(song, "all")).toHaveLength(4);
});
