import { expect, test } from "vitest";
import { AttemptLimiter } from "../src/attemptLimiter";

test("blocks after max failures until the window passes; success resets", () => {
  let now = 1_000;
  const limiter = new AttemptLimiter(3, 60_000, () => now);
  for (let i = 0; i < 3; i++) {
    expect(limiter.retryAfterMs("k")).toBe(0);
    limiter.fail("k");
  }
  expect(limiter.retryAfterMs("k")).toBe(60_000);
  expect(limiter.retryAfterMs("other")).toBe(0);
  now += 59_999;
  expect(limiter.retryAfterMs("k")).toBe(1);
  now += 1;
  expect(limiter.retryAfterMs("k")).toBe(0);

  limiter.fail("k");
  limiter.fail("k");
  limiter.reset("k");
  limiter.fail("k");
  limiter.fail("k");
  expect(limiter.retryAfterMs("k")).toBe(0);
});
