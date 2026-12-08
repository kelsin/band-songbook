// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { sanitizeSvg } from "../src/lib/svg";

const SVG = "http://www.w3.org/2000/svg";
const fixture = (n: string) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), "fixtures", `${n}.svg`), "utf8");
const FIXTURES = ["staff", "tab", "chord"];
const parseXml = (s: string) => new DOMParser().parseFromString(s, "image/svg+xml");
const NS_DECL = /^xmlns(:|$)/;

/** What an {@html} insertion would produce: re-parse the output as HTML. */
function asHtml(out: string): Element[] {
  const doc = new DOMParser().parseFromString(`<div id="r">${out}</div>`, "text/html");
  return [...doc.getElementById("r")!.querySelectorAll("*")];
}
const FORBIDDEN = /^(script|iframe|object|embed|img|style|form|foreignobject|set|animate\w*|use|image|a)$/i;

describe("sanitizeSvg on real LilyPond output", () => {
  test.each(FIXTURES)("%s: keeps all drawing elements and attributes", (name) => {
    const before = parseXml(fixture(name));
    const after = parseXml(sanitizeSvg(fixture(name)));
    for (const tag of ["path", "text", "tspan", "line", "rect", "g", "circle", "polygon"]) {
      expect(after.getElementsByTagName(tag).length, tag).toBe(before.getElementsByTagName(tag).length);
    }
    const beforeEls = [...before.getElementsByTagName("*")];
    const afterEls = [...after.getElementsByTagName("*")];
    const removedEls = new Set(beforeEls.map((e) => e.localName));
    for (const e of afterEls) removedEls.delete(e.localName);
    // Only <style> (tspan { white-space: pre }, re-applied in svg.css) is dropped on purpose.
    expect([...removedEls].filter((t) => t !== "style")).toEqual([]);
    const attrs = (els: Element[]) =>
      new Set(els.flatMap((e) => [...e.attributes].filter((a) => !NS_DECL.test(a.name)).map((a) => `${e.localName}@${a.name}`)));
    const lost = [...attrs(beforeEls)].filter((a) => !attrs(afterEls).has(a));
    expect(lost.filter((a) => !a.startsWith("style@"))).toEqual([]);
    // Rendered text (chord names, tab numbers) survives.
    const texts = (d: Document) => [...d.getElementsByTagName("text")].map((t) => t.textContent);
    expect(texts(after)).toEqual(texts(before));
  });

  test.each(FIXTURES)("%s: output re-parsed as HTML is all SVG-namespace and has no active elements", (name) => {
    const els = asHtml(sanitizeSvg(fixture(name)));
    expect(els.length).toBeGreaterThan(5);
    for (const e of els) {
      expect(e.namespaceURI).toBe(SVG);
      expect(e.localName).not.toMatch(FORBIDDEN);
    }
  });
});

const wrap = (inner: string, attrs = "") => `<svg xmlns="${SVG}" xmlns:xlink="http://www.w3.org/1999/xlink" ${attrs}>${inner}</svg>`;
const XHTML = 'xmlns="http://www.w3.org/1999/xhtml"';

describe("sanitizeSvg blocks attacks", () => {
  const bypasses: Record<string, string> = {
    "xhtml iframe srcdoc": wrap(`<iframe ${XHTML} srcdoc="&lt;script&gt;alert(1)&lt;/script&gt;"/>`),
    "xhtml iframe tab-obfuscated src": wrap(`<iframe ${XHTML} src="java&#9;script:alert(1)"/>`),
    "xhtml embed/object": wrap(`<embed ${XHTML} src="data:text/html,x"/><object ${XHTML} data="java&#10;script:1"/>`),
    "xhtml form/button formaction": wrap(`<form ${XHTML} action="javascript:1"><button formaction="javascript:1">x</button></form>`),
    "xhtml img external": wrap(`<img ${XHTML} src="http://t.example/x.png"/>`),
    "svg onload": wrap("<rect/>", 'onload="alert(1)"'),
    "script": wrap("<script>alert(1)</script><rect/>"),
    "prefixed svg:script": `<svg:svg xmlns:svg="${SVG}"><svg:script>alert(1)</svg:script><svg:rect/></svg:svg>`,
    "foreignObject": wrap("<foreignObject><div xmlns=\"http://www.w3.org/1999/xhtml\">x</div></foreignObject>"),
    "a href javascript (case)": wrap('<a href="JaVaScRiPt:alert(1)"><rect/></a>'),
    "a href javascript (entity+tab)": wrap('<a xlink:href="jav&#x61;&#9;script:alert(1)"><rect/></a>'),
    "a href javascript (newline)": wrap('<a href="java&#10;script:alert(1)"><rect/></a>'),
    "use data href": wrap('<use href="data:image/svg+xml,&lt;svg onload=alert(1)&gt;"/>'),
    "use xlink external": wrap('<use xlink:href="http://t.example/x.svg#a"/>'),
    "image external": wrap('<image href="http://t.example/x.png"/>'),
    "style element import": wrap('<style>@import "http://t.example/x.css"; rect{fill:url(http://t.example/)}</style>'),
    "smil set": wrap('<a href="#a"><set attributeName="href" to="java&#9;script:alert(1)"/></a>'),
    "smil animate": wrap('<a href="#a"><animate attributeName="href" values="javascript:1"/></a>'),
    "style attr css escape": wrap('<rect style="fill:u\\72l(http://t.example/)"/>'),
    "fill url external": wrap('<rect fill="url(http://t.example/x)"/>'),
  };
  test.each(Object.entries(bypasses))("%s", (_n, input) => {
    const out = sanitizeSvg(input);
    expect(out).not.toMatch(/script|iframe|embed|object|form|button|<img|<style|foreignobject|<set|<animate|<use|<image|<a[ >]|\bon\w+=|javascript|t\.example|style=|href|xhtml/i);
    for (const e of asHtml(out)) {
      expect(e.namespaceURI).toBe(SVG);
      expect(e.localName).not.toMatch(FORBIDDEN);
    }
  });

  test("backslash (CSS hex escape) attribute values are dropped", () => {
    const out = sanitizeSvg(wrap('<rect fill="u\\72l(http://t.example/x#g)" stroke="\\75 rl(http://t.example/y#g)" width="1"/>'));
    expect(out).toContain("<rect");
    expect(out).toContain('width="1"');
    expect(out).not.toMatch(/fill=|stroke=|t\.example/);
  });

  test("absurdly deep nesting yields an empty string and does not throw", () => {
    const deep = wrap("<g>".repeat(1000) + "</g>".repeat(1000));
    expect(sanitizeSvg(deep)).toBe("");
    const ok = wrap("<g>".repeat(30) + "</g>".repeat(30));
    expect(sanitizeSvg(ok)).toContain("<g>");
  });

  test("markup inside text stays text", () => {
    const out = sanitizeSvg(wrap("<text>&lt;b&gt;x&lt;/b&gt;<title>&lt;img src=x&gt;</title></text>"));
    expect(asHtml(out).map((e) => e.localName)).not.toContain("b");
    expect(asHtml(out).map((e) => e.localName)).not.toContain("img");
    expect(out).toContain("&lt;b&gt;x&lt;/b&gt;");
  });

  test("non-SVG or malformed input yields an empty string", () => {
    expect(sanitizeSvg("<svg><")).toBe("");
    expect(sanitizeSvg(`<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>`)).toBe("");
  });
});
