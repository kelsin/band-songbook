// STUB until Task 4
export type Tuning = { name: string; strings: string[] };

const KNOWN = ["standard", "drop d", "drop-d", "dadgad"];

// STUB until Task 4
export function parseTuning(input: string): Tuning {
  if (!KNOWN.includes(input.trim().toLowerCase())) {
    throw new Error(`Unknown tuning: ${input}`);
  }
  return { name: input, strings: [] };
}
