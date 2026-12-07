#!/usr/bin/env node
// Recovery for a lost admin password: sets a new temporary password that must be changed at
// next sign-in, re-enables the account, and signs it out everywhere.
// Usage: npm run admin:reset-password [-- <username>]   (defaults to Admin)
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { openAuthStore } from "../src/server/auth-store.mjs";

const username = process.argv[2] ?? "Admin";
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
    const { password } = await store.resetPassword(username);
    console.log(`Temporary password for ${user.username}: ${password}\nSign in to Agent workspace and choose a new password.`);
  }
} finally {
  store.close();
}
