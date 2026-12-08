import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { openDb } from "../src/db";
import { type OidcIdentity, UserStore, UserStoreError } from "../src/users";

const SETUP = "correct-horse-battery-staple-0123456789";
const gh: OidcIdentity = { issuer: "github", subject: "1", name: "Alice GH", provider: "github" };
const dc: OidcIdentity = { issuer: "discord", subject: "2", name: "Alice DC", provider: "discord" };
const other: OidcIdentity = { issuer: "github", subject: "9", name: "Bob", provider: "github" };

describe("identities migration", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "idmig-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  test("foreign keys are enforced", () => {
    const db = openDb(":memory:");
    expect(() => db.prepare("INSERT INTO identities VALUES ('i', 'nobody', 'a', 'b', 'oidc', 'n', 1)").run()).toThrow(/FOREIGN KEY/);
  });

  test("moves single-identity rows into identities and keeps sign-in working", () => {
    const file = path.join(dir, "songbook.db");
    const old = new Database(file);
    old.pragma("foreign_keys = OFF");
    old.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE user_identities (
        issuer TEXT NOT NULL, subject TEXT NOT NULL,
        user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
        PRIMARY KEY (issuer, subject)
      );
      INSERT INTO users VALUES ('u1', 'Alice'), ('u2', 'Bob'), ('u3', 'Gail');
      INSERT INTO user_identities VALUES ('https://idp.test', 'a-sub', 'u1'), ('https://idp.test', 'b-sub', 'u2'),
        ('https://accounts.google.com', 'g-sub', 'u3'), ('https://idp.test', 'orphan', 'gone');
    `);
    old.close();

    const db = openDb(file);
    const users = new UserStore(db);
    expect(users.byIdentity("https://idp.test", "a-sub")?.id).toBe("u1");
    expect(users.byIdentity("https://idp.test", "b-sub")?.name).toBe("Bob");
    expect(users.identities("u3")[0]!.provider).toBe("google");
    expect(users.identityRow("https://idp.test", "orphan")).toBeUndefined();
    expect(users.identities("u1")).toEqual([{ id: expect.any(String), provider: "oidc", name: "Alice" }]);
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'user_identities'").get()).toBeUndefined();
    const before = users.identities("u1");
    db.close();

    // Forward-only and idempotent: a second boot changes nothing.
    const again = new UserStore(openDb(file));
    expect(again.identities("u1")).toHaveLength(1);
    expect(again.list()).toHaveLength(3);
    expect(again.identities("u1")).toEqual(before);
  });
});

describe("UserStore identities", () => {
  let users: UserStore;
  let aliceId: string;
  beforeEach(() => {
    users = new UserStore(openDb(":memory:"));
    aliceId = users.claimAdmin(SETUP, SETUP, gh).id;
  });

  test("a new user's identity records its provider and name", () => {
    expect(users.identities(aliceId)).toEqual([{ id: expect.any(String), provider: "github", name: "Alice GH" }]);
  });

  test("link attaches a second identity; the user is found by either", () => {
    expect(users.linkIdentity(aliceId, dc)).toBe("linked");
    expect(users.byIdentity("discord", "2")?.id).toBe(aliceId);
    expect(users.byIdentity("github", "1")?.id).toBe(aliceId);
    expect(users.identities(aliceId).map((i) => i.provider)).toEqual(["github", "discord"]);
  });

  test("linking an identity already on the same account is a no-op", () => {
    expect(users.linkIdentity(aliceId, gh)).toBe("exists");
    users.linkIdentity(aliceId, dc);
    expect(users.linkIdentity(aliceId, dc)).toBe("exists");
    expect(users.identities(aliceId)).toHaveLength(2);
  });

  test("linking an identity that belongs to another user is refused", () => {
    const bobId = users.acceptInvite(users.createInvite(users.get(aliceId)!), other).id;
    expect(() => users.linkIdentity(aliceId, other)).toThrow(UserStoreError);
    try {
      users.linkIdentity(aliceId, other);
    } catch (err) {
      expect((err as UserStoreError).code).toBe("identity_taken");
    }
    expect(users.identities(bobId)).toHaveLength(1);
    expect(users.identities(aliceId)).toHaveLength(1);
  });

  test("a new sign-in with a linked identity cannot create a second user or burn an invite", () => {
    users.linkIdentity(aliceId, dc);
    const code = users.createInvite(users.get(aliceId)!);
    expect(() => users.acceptInvite(code, dc)).toThrow(/already/);
  });

  test("unlink removes one of two but never the last", () => {
    users.linkIdentity(aliceId, dc);
    const [first, second] = users.identities(aliceId);
    users.unlinkIdentity(aliceId, second!.id);
    expect(users.identities(aliceId)).toEqual([first]);
    expect(users.byIdentity("discord", "2")).toBeUndefined();
    expect(() => users.unlinkIdentity(aliceId, first!.id)).toThrow(/last/);
    expect(users.identities(aliceId)).toHaveLength(1);
  });

  test("unlink cannot touch another user's identity or an unknown one", () => {
    const bobId = users.acceptInvite(users.createInvite(users.get(aliceId)!), other).id;
    users.linkIdentity(aliceId, dc);
    const bobIdentity = users.identities(bobId)[0]!;
    users.linkIdentity(bobId, { issuer: "discord", subject: "77", name: "B", provider: "discord" });
    expect(() => users.unlinkIdentity(aliceId, bobIdentity.id)).toThrow(/no such/);
    expect(() => users.unlinkIdentity(aliceId, "nope")).toThrow(/no such/);
    expect(users.identities(bobId)).toHaveLength(2);
  });
});
