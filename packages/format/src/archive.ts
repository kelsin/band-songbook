/**
 * Sets the `archived:` flag by editing only that line of the `---` header,
 * leaving every other byte (other keys, comments, line endings) untouched.
 * Throws if the source has no valid header block.
 */
export function setArchived(source: string, archived: boolean): string {
  const lines = source.split(/(?<=\n)/);
  const text = (l: string) => l.replace(/\r?\n$/, "");
  const eolOf = (l: string) => l.slice(text(l).length);
  if (lines[0] === undefined || text(lines[0]).trim() !== "---") throw new Error("Song must start with a --- header");
  const close = lines.findIndex((l, i) => i > 0 && text(l).trim() === "---");
  if (close < 0) throw new Error("Header is missing its closing ---");
  const value = `archived: ${archived}`;
  const at = lines.findIndex((l, i) => i > 0 && i < close && /^archived\s*:/.test(text(l)));
  if (at >= 0) {
    lines[at] = value + eolOf(lines[at]!);
  } else {
    const eol = eolOf(lines[0]) || "\n";
    lines.splice(close, 0, value + eol);
  }
  return lines.join("");
}
