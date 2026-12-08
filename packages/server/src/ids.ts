/** Ids become file names, so only a conservative character set is ever allowed. */
export const SAFE_ID_PATTERN = "^[A-Za-z0-9_-]+$";
const SAFE_ID = new RegExp(SAFE_ID_PATTERN);

export class UnsafeIdError extends Error {
  constructor() {
    super("invalid id");
    this.name = "UnsafeIdError";
  }
}

export function assertSafeId(id: string): string {
  if (typeof id !== "string" || !SAFE_ID.test(id)) throw new UnsafeIdError();
  return id;
}
