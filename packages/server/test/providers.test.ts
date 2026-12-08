import { expect, test } from "vitest";
import { createProviders } from "../src/providers";

test("one provider per configured entry, in button order", () => {
  const c = { clientId: "a", clientSecret: "b" };
  const list = createProviders({ oidc: { ...c, issuerUrl: "https://idp.test" }, google: c, discord: c, github: c });
  expect(list.map((p) => [p.id, p.name])).toEqual([
    ["github", "GitHub"],
    ["discord", "Discord"],
    ["google", "Google"],
    ["oidc", "OpenID Connect"],
  ]);
  expect(createProviders({ google: c }).map((p) => p.id)).toEqual(["google"]);
});
