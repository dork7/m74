// Local portal accounts: scrypt password hashes, opaque session tokens (only their SHA-256 is stored),
// idle and absolute session expiry, and a small in-memory lockout for repeated failed sign-ins.
import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
const inputLimits = { passwordMin: 10, passwordMax: 200, displayName: 80 };

const scrypt = promisify(scryptCallback);
const scryptParams = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const sessionIdleMs = 8 * 60 * 60 * 1000;
export const sessionMaxMs = 24 * 60 * 60 * 1000;
export const minPasswordLength = inputLimits.passwordMin;
const maxFailures = 5;
const lockoutMs = 60 * 1000;
/**
 * Password of the Admin account created on first start, and of accounts reset by the admin script.
 * By request it is kept until changed by hand (no forced change); see the README's known gaps.
 */
export const defaultAdminPassword = "admin123";
export const usernamePattern = /^[A-Za-z][A-Za-z0-9._-]{1,31}$/;

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await scrypt(password.normalize("NFC"), salt, 32, scryptParams);
  return `scrypt$${scryptParams.N}$${scryptParams.r}$${scryptParams.p}$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

export async function verifyPassword(password, stored) {
  const [scheme, N, r, p, salt, hash] = String(stored).split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64url");
  const actual = await scrypt(password.normalize("NFC"), Buffer.from(salt, "base64url"), expected.length,
    { N: Number(N), r: Number(r), p: Number(p), maxmem: scryptParams.maxmem });
  return timingSafeEqual(actual, expected);
}

export function passwordProblem(password) {
  if (typeof password !== "string" || password.length < minPasswordLength) {
    return `Use at least ${minPasswordLength} characters.`;
  }
  if (password.length > inputLimits.passwordMax) return `Use at most ${inputLimits.passwordMax} characters.`;
  return null;
}

export function temporaryPassword() {
  return randomBytes(15).toString("base64url");
}

const tokenHash = (token) => createHash("sha256").update(token).digest("hex");

function toUser(row) {
  return row && {
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    mustChangePassword: Boolean(row.must_change_password),
    disabled: Boolean(row.disabled),
    createdAt: row.created_at,
    createdBy: row.created_by,
  };
}

export function openAuthStore(path, { now = () => Date.now() } = {}) {
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        display_name TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('admin', 'agent')),
        password_hash TEXT NOT NULL,
        must_change_password INTEGER NOT NULL DEFAULT 1 CHECK (must_change_password IN (0, 1)),
        disabled INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0, 1)),
        created_at TEXT NOT NULL,
        created_by TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        last_seen INTEGER NOT NULL
      ) STRICT;
    `);
    const userColumns = "id, username, display_name, role, password_hash, must_change_password, disabled, created_at, created_by";
    const count = db.prepare("SELECT COUNT(*) AS n FROM users");
    const byName = db.prepare(`SELECT ${userColumns} FROM users WHERE username = ?`);
    const list = db.prepare(`SELECT ${userColumns} FROM users ORDER BY username COLLATE NOCASE`);
    const insert = db.prepare(`
      INSERT INTO users(username, display_name, role, password_hash, must_change_password, created_at, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const setPassword = db.prepare("UPDATE users SET password_hash = ?, must_change_password = ? WHERE id = ?");
    const setDisabled = db.prepare("UPDATE users SET disabled = ? WHERE id = ?");
    const setRole = db.prepare("UPDATE users SET role = ? WHERE id = ?");
    const activeAdmins = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND disabled = 0");
    const insertSession = db.prepare("INSERT INTO sessions(token_hash, user_id, created_at, last_seen) VALUES (?, ?, ?, ?)");
    const sessionUser = db.prepare(`
      SELECT ${userColumns.split(", ").map((column) => `users.${column}`).join(", ")}, sessions.created_at AS session_created, sessions.last_seen
      FROM sessions JOIN users ON users.id = sessions.user_id WHERE sessions.token_hash = ?
    `);
    const touch = db.prepare("UPDATE sessions SET last_seen = ? WHERE token_hash = ?");
    const deleteSession = db.prepare("DELETE FROM sessions WHERE token_hash = ?");
    const deleteUserSessions = db.prepare("DELETE FROM sessions WHERE user_id = ?");
    const deleteOtherSessions = db.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?");
    const deleteExpired = db.prepare("DELETE FROM sessions WHERE last_seen < ? OR created_at < ?");
    const failures = new Map();
    // Compared against when the username doesn't exist, so timing doesn't reveal which accounts exist.
    const dummyHash = hashPassword(randomBytes(16).toString("hex"));

    function adminGuard(row, change) {
      if (row.role !== "admin" || row.disabled) return null;
      const removesAdmin = change === "disable" || change === "demote";
      return removesAdmin && activeAdmins.get().n <= 1 ? "Keep at least one active admin." : null;
    }

    return {
      /** Creates the default Admin account when no accounts exist. Returns its initial password, or null. */
      async ensureDefaultAdmin(password) {
        if (count.get().n > 0) return null;
        const initial = password || defaultAdminPassword;
        const mustChange = initial === defaultAdminPassword ? 0 : 1;
        insert.run("Admin", "Administrator", "admin", await hashPassword(initial), mustChange, new Date(now()).toISOString(), null);
        return initial;
      },

      async createUser({ username, displayName, role, password }, createdBy) {
        if (!usernamePattern.test(username ?? "")) return { error: "Use 2–32 letters, digits, dots, dashes or underscores, starting with a letter." };
        if (byName.get(username)) return { error: "That username is taken." };
        if (typeof displayName !== "string" || !displayName.trim() || displayName.length > inputLimits.displayName) {
          return { error: `Enter a display name of up to ${inputLimits.displayName} characters.` };
        }
        if (role !== "admin" && role !== "agent") return { error: "Choose a role." };
        const problem = passwordProblem(password);
        if (problem) return { error: problem };
        insert.run(username, displayName.trim(), role, await hashPassword(password), 1, new Date(now()).toISOString(), createdBy ?? null);
        return { user: toUser(byName.get(username)) };
      },

      async signIn(username, password) {
        const key = String(username ?? "").toLowerCase();
        const failure = failures.get(key);
        if (failure && failure.count >= maxFailures && now() - failure.at < lockoutMs) return { error: "locked" };
        const row = typeof username === "string" ? byName.get(username) : undefined;
        const valid = typeof password === "string" &&
          await verifyPassword(password, row?.password_hash ?? await dummyHash) && Boolean(row) && !row.disabled;
        if (!valid) {
          const previous = failures.get(key);
          failures.set(key, { count: previous && now() - previous.at < lockoutMs ? previous.count + 1 : 1, at: now() });
          return { error: "invalid" };
        }
        failures.delete(key);
        const token = randomBytes(32).toString("base64url");
        insertSession.run(tokenHash(token), row.id, now(), now());
        return { token, user: toUser(row) };
      },

      /** The signed-in user for a session token, refreshing its idle timer, or undefined. */
      sessionUser(token) {
        if (typeof token !== "string" || !token) return undefined;
        const hash = tokenHash(token);
        const row = sessionUser.get(hash);
        if (!row) return undefined;
        if (row.disabled || now() - row.last_seen > sessionIdleMs || now() - row.session_created > sessionMaxMs) {
          deleteSession.run(hash);
          return undefined;
        }
        touch.run(now(), hash);
        return toUser(row);
      },

      signOut(token) {
        if (typeof token === "string") deleteSession.run(tokenHash(token));
      },

      async changePassword(username, currentPassword, newPassword, keepToken) {
        const row = byName.get(username);
        if (!row || typeof currentPassword !== "string" || !await verifyPassword(currentPassword, row.password_hash)) {
          return { error: "Your current password is incorrect." };
        }
        const problem = passwordProblem(newPassword);
        if (problem) return { error: problem };
        if (newPassword === currentPassword) return { error: "Choose a password different from the current one." };
        setPassword.run(await hashPassword(newPassword), 0, row.id);
        deleteOtherSessions.run(row.id, keepToken ? tokenHash(keepToken) : "");
        return { user: toUser(byName.get(username)) };
      },

      /**
       * Sets a temporary password that must be changed at next sign-in, and signs the user out everywhere.
       * Only the default admin password may skip the length rule, since it can't be kept.
       */
      async resetPassword(username, password = temporaryPassword()) {
        const row = byName.get(username);
        if (!row) return { error: "No such user." };
        const problem = password === defaultAdminPassword ? null : passwordProblem(password);
        if (problem) return { error: problem };
        setPassword.run(await hashPassword(password), password === defaultAdminPassword ? 0 : 1, row.id);
        deleteUserSessions.run(row.id);
        return { user: toUser(byName.get(username)), password };
      },

      setDisabled(username, disabled) {
        const row = byName.get(username);
        if (!row) return { error: "No such user." };
        const problem = disabled ? adminGuard(row, "disable") : null;
        if (problem) return { error: problem };
        setDisabled.run(disabled ? 1 : 0, row.id);
        if (disabled) deleteUserSessions.run(row.id);
        return { user: toUser(byName.get(username)) };
      },

      setRole(username, role) {
        const row = byName.get(username);
        if (!row) return { error: "No such user." };
        if (role !== "admin" && role !== "agent") return { error: "Choose a role." };
        const problem = role === "agent" ? adminGuard(row, "demote") : null;
        if (problem) return { error: problem };
        setRole.run(role, row.id);
        return { user: toUser(byName.get(username)) };
      },

      list: () => list.all().map(toUser),
      user: (username) => toUser(byName.get(username)),
      purgeExpiredSessions: () => deleteExpired.run(now() - sessionIdleMs, now() - sessionMaxMs),
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
