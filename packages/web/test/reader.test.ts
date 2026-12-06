// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import Reader from "../src/lib/components/Reader.svelte";
import type { SongRecord, SongRenders } from "../src/lib/db";
import { buildReaderModel } from "../src/lib/reader";
import { sanitizeSvg } from "../src/lib/svg";
import { initViewAs, setViewAs, viewAs } from "../src/lib/viewAs";
import { get } from "svelte/store";

const svg = (label: string) => `<svg xmlns="http://www.w3.org/2000/svg"><title>${label}</title></svg>`;

const SOURCE = `---
title: Reader Song
artist: Someone
tuning: Drop D
tags: [learning]
youtube: [https://youtu.be/a, "https://youtu.be/b", "javascript:alert(1)"]
---

## Drums {roles: drums}
Kick on one

## Intro
[Am]Hello [G]world

## Riff {roles: guitar1, guitar2}
\`\`\`ly guitar
c4
\`\`\`

## Synth {roles: guitar2}
\`\`\`ly piano
c4
\`\`\`
`;

const renders: SongRenders = {
  blocks: {
    // original indices: 0 Drums, 1 Intro, 2 Riff, 3 Synth
    "2:0": { ok: true, staff: svg("guitar-staff"), tab: svg("guitar-tab") },
    "3:0": { ok: true, staff: svg("piano-staff") },
  },
  chords: { Am: svg("am-diagram") },
  chordErrors: { G: "bad chord" },
};

const record = (over: Partial<SongRecord> = {}): SongRecord => ({
  id: "s1",
  version: 1,
  source: SOURCE,
  renders,
  ...over,
});

const roles = ["drums", "guitar1", "guitar2"];

beforeEach(() => {
  localStorage.clear();
  setViewAs(["guitar2"]);
});

describe("reader", () => {
  test("viewAs filters sections; Show all reveals the drums section", async () => {
    render(Reader, { record: record(), roles, mine: ["guitar2"] });
    expect(screen.queryByRole("heading", { name: /^Drums/ })).toBeNull();
    expect(screen.getByRole("heading", { name: "Intro" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: /^Riff/ })).toBeTruthy();
    await userEvent.selectOptions(screen.getByLabelText("View as"), "all");
    expect(screen.getByRole("heading", { name: /^Drums/ })).toBeTruthy();
  });

  test("toggle switches a guitar block between staff and tab", async () => {
    const { container } = render(Reader, { record: record(), roles, mine: ["guitar2"] });
    expect(container.querySelector("title")?.textContent).toBe("am-diagram");
    const riff = screen.getByRole("heading", { name: /^Riff/ }).closest("section")!;
    expect(riff.querySelector("svg title")?.textContent).toBe("guitar-staff");
    await userEvent.click(within(riff).getByRole("button", { name: "Tab" }));
    expect(riff.querySelector("svg title")?.textContent).toBe("guitar-tab");
    await userEvent.click(within(riff).getByRole("button", { name: "Staff" }));
    expect(riff.querySelector("svg title")?.textContent).toBe("guitar-staff");
  });

  test("a piano block has no toggle", () => {
    render(Reader, { record: record(), roles, mine: ["guitar2"] });
    const synth = screen.getByRole("heading", { name: /^Synth/ }).closest("section")!;
    expect(synth.querySelector("svg title")?.textContent).toBe("piano-staff");
    expect(within(synth).queryByRole("button", { name: "Tab" })).toBeNull();
  });

  test("renders lookup uses ORIGINAL indices when an earlier section is filtered out", () => {
    // Drums (index 0) is hidden; Riff is shown at filtered position 1 but is
    // original section 2.
    render(Reader, { record: record(), roles, mine: ["guitar2"] });
    const riff = screen.getByRole("heading", { name: /^Riff/ }).closest("section")!;
    expect(riff.querySelector("svg title")?.textContent).toBe("guitar-staff");
    expect(riff.textContent).not.toContain("Rendering");
  });

  test("youtube links: both http(s) render, javascript: does not", () => {
    render(Reader, { record: record(), roles, mine: ["guitar2"] });
    const a = screen.getByRole("link", { name: /youtu\.be\/a/ });
    expect(a.getAttribute("target")).toBe("_blank");
    expect(a.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.getByRole("link", { name: /youtu\.be\/b/ })).toBeTruthy();
    expect(document.querySelector('a[href^="javascript:"]')).toBeNull();
  });

  test("shows tuning and tags", () => {
    render(Reader, { record: record(), roles, mine: ["guitar2"] });
    expect(screen.getByText(/drop-d/i)).toBeTruthy();
    expect(screen.getByText("learning")).toBeTruthy();
  });

  test("renders:null shows Rendering… placeholders, not errors", () => {
    render(Reader, { record: record({ renders: null }), roles, mine: ["guitar2"] });
    expect(screen.getAllByText("Rendering…").length).toBeGreaterThanOrEqual(2);
  });

  test("ok:false render shows its error text", () => {
    const r: SongRenders = { ...renders, blocks: { "2:0": { ok: false, error: "LilyPond exploded" } } };
    render(Reader, { record: record({ renders: r }), roles, mine: ["guitar2"] });
    expect(screen.getByText("LilyPond exploded")).toBeTruthy();
  });

  test("unparseable source shows an error and does not throw", () => {
    render(Reader, { record: record({ source: "not a song" }), roles, mine: [] });
    expect(screen.getByRole("alert").textContent).toMatch(/header/i);
  });

  test("chords render over lyrics; errored chords show name only; diagrams toggle persists", async () => {
    const { container } = render(Reader, { record: record(), roles, mine: ["guitar2"] });
    expect(container.querySelectorAll(".chord").length).toBe(2);
    expect(screen.getByText("G", { selector: ".diagram-name" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: /chord diagrams/i }));
    expect(localStorage.getItem("songbook.chordDiagrams")).toBe("hidden");
    expect(container.querySelector(".diagrams svg")).toBeNull();
  });
});

describe("buildReaderModel", () => {
  test("keys use original indices", () => {
    const m = buildReaderModel(record(), ["guitar2"]);
    if ("parseError" in m && m.parseError !== undefined) throw new Error("unexpected");
    if (!("sections" in m)) throw new Error("unexpected");
    expect(m.sections.map((s) => s.title)).toEqual(["Intro", "Riff", "Synth"]);
    expect(m.sections[1]!.blocks[0]!.key).toBe("2:0");
  });
});

const me = (roles: string[]) => ({ id: "u", name: "n", isAdmin: false, roles });

describe("viewAs store", () => {
  test("defaults to the user's roles, or all when none; persists", () => {
    localStorage.clear();
    initViewAs(me(["drums"]));
    expect(get(viewAs)).toEqual(["drums"]);
    localStorage.clear();
    initViewAs(me([]));
    expect(get(viewAs)).toBe("all");
    setViewAs(["bass"]);
    expect(JSON.parse(localStorage.getItem("songbook.viewAs")!)).toEqual(["bass"]);
    initViewAs(me(["drums"]));
    expect(get(viewAs)).toEqual(["bass"]);
  });
});

describe("sanitizeSvg", () => {
  const dirty = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" onload="x()">
    <script>alert(1)</script>
    <foreignObject><div>hi</div></foreignObject>
    <a href="javascript:alert(1)"><rect onclick="x()" width="1" height="1"/></a>
    <image href="https://evil.example/x.png"/>
    <image xlink:href="http://evil.example/x.png"/>
    <use href="#ok"/><use xlink:href="#ok2"/>
  </svg>`;
  test("strips active and external content, keeps fragment refs", () => {
    const out = sanitizeSvg(dirty);
    expect(out).not.toMatch(/script|foreignObject|onload|onclick|javascript:|evil\.example/i);
    expect(out).toContain('href="#ok"');
    expect(out).toContain("#ok2");
    expect(out).toContain("<rect");
  });
  test("returns empty string for unparseable input", () => {
    expect(sanitizeSvg("<svg><")).toBe("");
  });
});
