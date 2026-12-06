import { describe, expect, test } from "vitest";
import { parseSong, setArchived } from "../src";

const src = `---
title: T
# keep me
capo: 2
key: Em
tuning: Standard
---

## Verse
[Am]Hello
`;

describe("setArchived", () => {
  test("inserts the line, preserving everything else", () => {
    const out = setArchived(src, true);
    expect(out).toBe(src.replace("---\n\n## Verse", "archived: true\n---\n\n## Verse"));
    expect(out).toContain("capo: 2");
    expect(out).toContain("# keep me");
    const p = parseSong(out);
    expect(p.ok && p.song.meta.archived).toBe(true);
  });

  test("archive then restore changes only the archived line", () => {
    const a = setArchived(src, true);
    const b = setArchived(a, false);
    expect(b).toBe(src.replace("---\n\n## Verse", "archived: false\n---\n\n## Verse"));
    expect(setArchived(b, true)).toBe(a);
    const p = parseSong(b);
    expect(p.ok && p.song.meta.archived).toBe(false);
  });

  test("replaces an existing line in place", () => {
    const s = src.replace("key: Em\n", "key: Em\narchived: false\n");
    expect(setArchived(s, true)).toBe(s.replace("archived: false", "archived: true"));
  });

  test("CRLF stays CRLF", () => {
    const crlf = src.replace(/\n/g, "\r\n");
    const out = setArchived(crlf, true);
    expect(out.replace(/\r\n/g, "")).not.toContain("\n");
    expect(out).toContain("archived: true\r\n---\r\n");
    expect(setArchived(out, false)).toContain("archived: false\r\n");
  });

  test("no valid header throws", () => {
    expect(() => setArchived("hello", true)).toThrow();
    expect(() => setArchived("---\ntitle: x\n", true)).toThrow();
  });
});
