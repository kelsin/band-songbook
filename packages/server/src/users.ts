import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { bumpRevision, type Db } from "./db";

export type User = { id: string; name: string; isAdmin: boolean; roles: string[] };

/** A verified OIDC identity. `(issuer, subject)` is the stable identity key. */
export type OidcIdentity = {
  issuer: string;
  subject: string;
  name: string;
  /** Sign-in provider id ("github", ...); stamped by the auth routes. Defaults to "oidc". */
  provider?: string;
};

/** A sign-in method linked to a user. */
export type LinkedIdentity = { id: string; provider: string; name: string };

export type UserStoreErrorCode =
  | "invalid_token"
  | "already_claimed"
  | "already_registered"
  | "invalid_invite"
  | "forbidden"
  | "unknown_role"
  | "invalid_role"
  | "identity_taken"
  | "last_identity"
  | "not_found";

export class UserStoreError extends Error {
  constructor(
    readonly code: UserStoreErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "UserStoreError";
  }
}

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const ADMIN_KEY = "admin_user_id";
const MAX_ROLE_LENGTH = 64;
const MAX_NAME_LENGTH = 200;

const sha256 = (s: string) => createHash("sha256").update(s).digest();

/** Constant-time string comparison (hashing first makes lengths equal). */
function tokensMatch(given: string, expected: string): boolean {
  return timingSafeEqual(sha256(given), sha256(expected));
}

export class UserStore {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Creates the first user as the instance admin. Atomic: runs in an IMMEDIATE
   * transaction and only succeeds while there are no users at all, so a raced
   * second claim fails even with the right token.
   */
  claimAdmin(token: string, expected: string, identity: OidcIdentity): User {
    if (!expected || !tokensMatch(token, expected)) {
      throw new UserStoreError("invalid_token", "invalid setup token");
    }
    const id = this.db
      .transaction(() => {
        const { n } = this.db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number };
        const claimed = this.db.prepare("SELECT 1 FROM meta WHERE key = ?").get(ADMIN_KEY);
        if (n > 0 || claimed) throw new UserStoreError("already_claimed", "admin already claimed");
        const id = this.insertUser(identity);
        this.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run(ADMIN_KEY, id);
        return id;
      })
      .immediate();
    return this.get(id)!;
  }

  /** Returns a single-use invite code (128-bit random); only its sha256 is stored. */
  createInvite(by: User): string {
    const admin = this.requireAdmin(by);
    const code = randomBytes(16).toString("base64url");
    this.db
      .prepare("INSERT INTO invites (code_hash, created_by, expires_at) VALUES (?, ?, ?)")
      .run(sha256(code).toString("hex"), admin.id, this.now() + INVITE_TTL_MS);
    return code;
  }

  acceptInvite(code: string, identity: OidcIdentity): User {
    const id = this.db
      .transaction(() => {
        if (this.byIdentity(identity.issuer, identity.subject)) {
          throw new UserStoreError("already_registered", "identity already has a user");
        }
        const id = this.insertUser(identity);
        const used = this.db
          .prepare(
            "UPDATE invites SET used_by = ? WHERE code_hash = ? AND used_by IS NULL AND expires_at > ?",
          )
          .run(id, sha256(code).toString("hex"), this.now());
        // Throwing rolls back the user insert.
        if (used.changes !== 1) throw new UserStoreError("invalid_invite", "invalid or expired invite");
        return id;
      })
      .immediate();
    return this.get(id)!;
  }

  setRoles(admin: User, userId: string, roles: string[]): void {
    this.requireAdmin(admin);
    this.db
      .transaction(() => {
        if (!this.db.prepare("SELECT 1 FROM users WHERE id = ?").get(userId)) {
          throw new UserStoreError("not_found", "no such user");
        }
        const roleIds = [...new Set(roles)].map((name) => {
          const row = this.db.prepare("SELECT id FROM roles WHERE name = ?").get(name) as
            | { id: string }
            | undefined;
          if (!row) throw new UserStoreError("unknown_role", `unknown role: ${name}`);
          return row.id;
        });
        this.db.prepare("DELETE FROM user_roles WHERE user_id = ?").run(userId);
        const insert = this.db.prepare("INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)");
        for (const roleId of roleIds) insert.run(userId, roleId);
        bumpRevision(this.db);
      })
      .immediate();
  }

  /** Defines a role name. Idempotent. */
  defineRole(admin: User, name: string): void {
    this.requireAdmin(admin);
    const trimmed = name.trim();
    if (!trimmed || trimmed.length > MAX_ROLE_LENGTH) {
      throw new UserStoreError("invalid_role", `role names must be 1-${MAX_ROLE_LENGTH} characters`);
    }
    const r = this.db.prepare("INSERT OR IGNORE INTO roles (id, name) VALUES (?, ?)").run(randomUUID(), trimmed);
    if (r.changes > 0) bumpRevision(this.db);
  }

  identities(userId: string): LinkedIdentity[] {
    return this.db
      .prepare("SELECT id, provider, name FROM identities WHERE user_id = ? ORDER BY created_at, rowid")
      .all(userId) as LinkedIdentity[];
  }

  /** Attaches a verified identity to an existing user. Idempotent for the same user. */
  linkIdentity(userId: string, identity: OidcIdentity): "linked" | "exists" {
    return this.db
      .transaction((): "linked" | "exists" => {
        if (!this.db.prepare("SELECT 1 FROM users WHERE id = ?").get(userId)) {
          throw new UserStoreError("not_found", "no such user");
        }
        const owner = this.db
          .prepare("SELECT user_id FROM identities WHERE issuer = ? AND subject = ?")
          .get(identity.issuer, identity.subject) as { user_id: string } | undefined;
        if (owner) {
          if (owner.user_id === userId) return "exists";
          throw new UserStoreError("identity_taken", "already linked to a different account");
        }
        this.insertIdentity(userId, identity);
        return "linked";
      })
      .immediate();
  }

  /** Removes one sign-in method; the user's last one cannot be removed. */
  unlinkIdentity(userId: string, identityId: string): void {
    this.db
      .transaction(() => {
        const mine = this.db.prepare("SELECT id FROM identities WHERE user_id = ?").all(userId) as { id: string }[];
        if (!mine.some((i) => i.id === identityId)) throw new UserStoreError("not_found", "no such sign-in method");
        if (mine.length <= 1) throw new UserStoreError("last_identity", "cannot remove the last sign-in method");
        this.db.prepare("DELETE FROM identities WHERE id = ? AND user_id = ?").run(identityId, userId);
      })
      .immediate();
  }

  /** The identities row for a provider account, whoever owns it. */
  identityRow(issuer: string, subject: string): { id: string; userId: string; createdAt: number } | undefined {
    const row = this.db
      .prepare("SELECT id, user_id, created_at FROM identities WHERE issuer = ? AND subject = ?")
      .get(issuer, subject) as { id: string; user_id: string; created_at: number } | undefined;
    return row && { id: row.id, userId: row.user_id, createdAt: row.created_at };
  }

  /** True while identity `identityId` still belongs to `userId`. */
  ownsIdentity(userId: string, identityId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM identities WHERE id = ? AND user_id = ?").get(identityId, userId);
  }

  byIdentity(issuer: string, subject: string): User | undefined {
    const row = this.db
      .prepare("SELECT user_id FROM identities WHERE issuer = ? AND subject = ?")
      .get(issuer, subject) as { user_id: string } | undefined;
    return row ? this.get(row.user_id) : undefined;
  }

  get(id: string): User | undefined {
    const row = this.db.prepare("SELECT id, name FROM users WHERE id = ?").get(id) as
      | { id: string; name: string }
      | undefined;
    return row ? this.toUser(row) : undefined;
  }

  list(): User[] {
    const rows = this.db.prepare("SELECT id, name FROM users ORDER BY name, id").all() as {
      id: string;
      name: string;
    }[];
    return rows.map((r) => this.toUser(r));
  }

  listRoles(): string[] {
    return (this.db.prepare("SELECT name FROM roles ORDER BY name").all() as { name: string }[]).map(
      (r) => r.name,
    );
  }

  private toUser(row: { id: string; name: string }): User {
    const admin = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(ADMIN_KEY) as
      | { value: string }
      | undefined;
    const roles = this.db
      .prepare(
        "SELECT r.name FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ? ORDER BY r.name",
      )
      .all(row.id) as { name: string }[];
    return { id: row.id, name: row.name, isAdmin: admin?.value === row.id, roles: roles.map((r) => r.name) };
  }

  /** Re-checks admin status against the database; a caller-supplied `isAdmin` is not trusted. */
  private requireAdmin(user: User): User {
    const fresh = this.get(user.id);
    if (!fresh?.isAdmin) throw new UserStoreError("forbidden", "admin only");
    return fresh;
  }

  private insertUser(identity: OidcIdentity): string {
    const id = randomUUID();
    const name = (identity.name.trim() || identity.subject).slice(0, MAX_NAME_LENGTH);
    this.db.prepare("INSERT INTO users (id, name) VALUES (?, ?)").run(id, name);
    this.insertIdentity(id, identity);
    return id;
  }

  private insertIdentity(userId: string, identity: OidcIdentity): void {
    const name = (identity.name.trim() || identity.subject).slice(0, MAX_NAME_LENGTH);
    this.db
      .prepare(
        "INSERT INTO identities (id, user_id, issuer, subject, provider, name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(randomUUID(), userId, identity.issuer, identity.subject, identity.provider ?? "oidc", name, this.now());
  }
}
