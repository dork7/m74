#!/usr/bin/env node
// Recovery for a lost password: resets the account to the default password "admin123"
// (or a random one with --random), which must be changed at next sign-in. Also re-enables
// the account and signs it out everywhere.
// Usage: npm run admin:reset-password [-- <username>] [--random]   (defaults to Admin)
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { defaultAdminPassword, openAuthStore } from "../src/server/auth-store.mjs";

const args = process.argv.slice(2);
const username = args.find((arg) => !arg.startsWith("--")) ?? "Admin";
const random = args.includes("--random");
const dataDirectory = process.env.PORTAL_DATA_DIR ?? join(import.meta.dirname, "..", ".local-data");
mkdirSync(dataDirectory, { recursive: true });
const store = openAuthStore(join(dataDirectory, "portal-users.sqlite"));
try {
  if (!store.list().length) await store.ensureDefaultAdmin();
  const user = store.user(username);
  if (!user) {
    console.error(`No user named ${username}.`);
    process.exitCode = 1;
  } else {
    store.setDisabled(username, false);
    const { password } = await store.resetPassword(username, random ? undefined : defaultAdminPassword);
    console.log(random
      ? `Temporary password for ${user.username}: ${password}\nSign in to Agent workspace and choose a new password.`
      : `${user.username} now has the default password "${defaultAdminPassword}".\nSign in to Agent workspace and choose a new password.`);
  }
} finally {
  store.close();
}
