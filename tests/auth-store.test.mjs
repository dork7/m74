import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { hashPassword, openAuthStore, sessionIdleMs, sessionMaxMs, verifyPassword } from "../src/server/auth-store.mjs";

let directory;
let store;
let clock;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "auth-store-"));
  clock = Date.parse("2026-12-07T08:00:00Z");
  store = openAuthStore(join(directory, "users.sqlite"), { now: () => clock });
});

afterEach(async () => {
  store.close();
  await rm(directory, { recursive: true, force: true });
});

it("stores salted scrypt hashes, never the password", async () => {
  const [a, b] = [await hashPassword("same-password"), await hashPassword("same-password")];
  expect(a).toMatch(/^scrypt\$16384\$8\$1\$[\w-]+\$[\w-]+$/);
  expect(a).not.toBe(b);
  expect(a).not.toContain("same-password");
  expect(await verifyPassword("same-password", a)).toBe(true);
  expect(await verifyPassword("other-password", a)).toBe(false);
});

it("creates the default Admin with admin123 unless a password is given, and lets only that default skip the length rule", async () => {
  expect(await store.ensureDefaultAdmin()).toBe("admin123");
  expect((await store.signIn("Admin", "admin123")).user.mustChangePassword).toBe(false);
  expect((await store.resetPassword("Admin", "short")).error).toContain("at least 10");
  expect((await store.resetPassword("Admin")).user.mustChangePassword).toBe(true);
  expect((await store.resetPassword("Admin", "admin123")).user.mustChangePassword).toBe(false);
  expect((await store.changePassword("Admin", "admin123", "admin1234")).error).toContain("at least 10");
});

it("creates the default Admin only once", async () => {
  expect(await store.ensureDefaultAdmin("first-admin-password")).toBe("first-admin-password");
  expect(store.user("Admin").mustChangePassword).toBe(true);
  expect(await store.ensureDefaultAdmin("second-admin-password")).toBeNull();
  expect(store.list()).toEqual([expect.objectContaining({ username: "Admin", role: "admin", mustChangePassword: true })]);
});

it("expires sessions after 8 idle hours and after 24 hours in total", async () => {
  await store.ensureDefaultAdmin("first-admin-password");
  const { token } = await store.signIn("Admin", "first-admin-password");
  clock += sessionIdleMs - 1000;
  expect(store.sessionUser(token)?.username).toBe("Admin");
  clock += sessionIdleMs - 1000;
  expect(store.sessionUser(token)?.username).toBe("Admin");
  clock += sessionIdleMs + 1;
  expect(store.sessionUser(token)).toBeUndefined();

  const second = await store.signIn("Admin", "first-admin-password");
  for (let elapsed = 0; elapsed <= sessionMaxMs; elapsed += sessionIdleMs / 2) {
    clock += sessionIdleMs / 2;
    store.sessionUser(second.token);
  }
  expect(store.sessionUser(second.token)).toBeUndefined();
});

it("signs out other sessions when the password changes, keeping the current one", async () => {
  await store.ensureDefaultAdmin("first-admin-password");
  const laptop = await store.signIn("Admin", "first-admin-password");
  const desktop = await store.signIn("Admin", "first-admin-password");
  await store.changePassword("Admin", "first-admin-password", "second-admin-password", laptop.token);
  expect(store.sessionUser(laptop.token)?.mustChangePassword).toBe(false);
  expect(store.sessionUser(desktop.token)).toBeUndefined();
});

it("unlocks a locked-out username after a minute", async () => {
  await store.ensureDefaultAdmin("first-admin-password");
  for (let i = 0; i < 5; i++) await store.signIn("Admin", "wrong-password");
  expect((await store.signIn("Admin", "first-admin-password")).error).toBe("locked");
  clock += 61_000;
  expect((await store.signIn("Admin", "first-admin-password")).token).toEqual(expect.any(String));
});
