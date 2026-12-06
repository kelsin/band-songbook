const SVG_NS = "http://www.w3.org/2000/svg";

// Allowlists derived from the element and attribute names real LilyPond 2.24 output
// uses (staff, tab and FretBoards fixtures in test/fixtures). Everything else is
// dropped, so XHTML-namespaced elements, <script>, <style>, <foreignObject>, <use>,
// <image>, <a>, SMIL (<set>/<animate>), event handlers and all links never survive.
const ELEMENTS = new Set(["svg", "g", "rect", "path", "text", "tspan", "line", "circle", "polygon"]);
const ATTRIBUTES = new Set([
  "version", "width", "height", "viewBox", "transform", "color",
  "x", "y", "x1", "y1", "x2", "y2", "r", "ry", "d", "points",
  "fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin",
  "font-family", "font-size", "font-style", "font-weight", "text-anchor",
]);
// Defence in depth for the allowed attributes: no CSS url() or script schemes.
const UNSAFE_VALUE = /url\(|javascript:|data:|expression\(/;

function safeValue(value: string): boolean {
  // A backslash is a CSS escape (u\72l( decodes to url(); LilyPond never emits one.
  if (value.includes("\\")) return false;
  // Strip whitespace/control characters (tab/newline obfuscation).
  const flat = value.replace(/[\u0000-\u0020]/g, "").toLowerCase();
  return !UNSAFE_VALUE.test(flat);
}

const MAX_DEPTH = 64;

function clean(el: Element, depth = 0): void {
  if (depth > MAX_DEPTH) throw new RangeError("SVG nested too deeply");
  for (const child of [...el.childNodes]) {
    if (child.nodeType === 3) continue; // text stays text
    if (child.nodeType === 1) {
      const c = child as Element;
      // A prefix (<svg:g>) would re-parse as an unknown HTML element.
      if (c.namespaceURI === SVG_NS && c.prefix === null && ELEMENTS.has(c.localName)) {
        for (const attr of [...c.attributes]) {
          if (attr.namespaceURI !== null || !ATTRIBUTES.has(attr.name) || !safeValue(attr.value)) {
            c.removeAttributeNode(attr);
          }
        }
        clean(c, depth + 1);
        continue;
      }
    }
    child.remove(); // disallowed element (with its subtree), comment, CDATA, PI
  }
}

/**
 * Allowlist sanitiser for server-rendered SVG (LilyPond output built from user
 * text) before it is inserted with {@html}. Parses as SVG, keeps only known-safe
 * SVG-namespace elements and attributes, and re-serialises. Returns "" if the input
 * is not well-formed SVG with an SVG-namespace root.
 */
export function sanitizeSvg(svg: string): string {
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  const root = doc.documentElement;
  if (!root || root.namespaceURI !== SVG_NS || root.localName !== "svg" || doc.querySelector("parsererror")) return "";
  const holder = doc.createElementNS(SVG_NS, "g");
  holder.append(root); // lets clean() treat the root like any child
  try {
    clean(holder);
  } catch {
    return "";
  }
  return holder.firstElementChild ? new XMLSerializer().serializeToString(holder.firstElementChild) : "";
}
