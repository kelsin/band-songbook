const SVG_NS = "http://www.w3.org/2000/svg";
const HREF_ATTRS = new Set(["href", "xlink:href"]);

/**
 * Defensive sanitiser for server-rendered SVG (LilyPond output built from user
 * text) before it is inserted with {@html}. Removes scripts, foreignObject,
 * event handlers, javascript: URLs and any non-fragment href. Returns "" if the
 * input is not well-formed SVG.
 */
export function sanitizeSvg(svg: string): string {
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  const root = doc.documentElement;
  if (!root || root.localName !== "svg" || root.namespaceURI !== SVG_NS || doc.querySelector("parsererror")) return "";

  for (const el of [...doc.querySelectorAll("*")]) {
    const name = el.localName.toLowerCase();
    if (name === "script" || name === "foreignobject") {
      el.remove();
      continue;
    }
    for (const attr of [...el.attributes]) {
      const attrName = attr.name.toLowerCase();
      const value = attr.value.trim();
      const external = HREF_ATTRS.has(attrName) && !value.startsWith("#");
      const active = /javascript:/i.test(value) || /url\(\s*['"]?(?!#)/i.test(value);
      if (attrName.startsWith("on") || external || active) el.removeAttribute(attr.name);
    }
  }
  return new XMLSerializer().serializeToString(root);
}
