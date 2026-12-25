#!/usr/bin/env node
// Imports Source resolutions from a text file into <data dir>/source-resolutions.sqlite.
// Usage: npm run import:source-resolutions -- path/to/file.txt [--dry-run] [--by <username>]
// Entries are masked and cleaned by previewResolutions before anything is stored. Output gives counts and a
// reason per entry number, never the entry text. Entries are attributed to --by, or to "text-import".
import { existsSync, mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { inputLimits } from "../src/limits.ts";
import { previewResolutions } from "../src/server/resolution-import.ts";
import { openSourceResolutionStore } from "../src/server/source-resolution-store.mjs";

const usage = "Usage: npm run import:source-resolutions -- path/to/file.txt [--dry-run] [--by <username>]";
const defaultAuthor = "text-import";

/** Reads the command line; returns { error } when it can't be used. */
export function parseArgs(args) {
  const dryRun = args.includes("--dry-run");
  const byIndex = args.indexOf("--by");
  const by = byIndex >= 0 ? args[byIndex + 1] : defaultAuthor;
  if (byIndex >= 0 && (!by || by.startsWith("--") || by.length > inputLimits.username)) return { error: usage };
  const files = args.filter((arg, index) => !arg.startsWith("--") && (byIndex < 0 || index !== byIndex + 1));
  return files.length === 1 ? { file: files[0], dryRun, by } : { error: usage };
}

/** One line per entry, by its number: what happens to it and any flags. Never includes the entry text. */
export function reportLines(preview, dryRun) {
  const { toSave, merged, skipped, flagged } = preview.counts;
  const summary = dryRun
    ? `Dry run: ${toSave} to save, ${merged} merged, ${skipped} skipped, ${flagged} flagged. Nothing was saved.`
    : `Saved ${toSave}, merged ${merged}, skipped ${skipped}, flagged ${flagged}.`;
  const lines = preview.entries.map((entry) =>
    `Entry ${entry.index + 1}: ${entry.reason}` + (entry.flags.length ? ` Flagged: ${entry.flags.join(" ")}` : ""));
  return [summary, ...lines];
}

/** Previews `text` against `store` (may be null on a dry run with no database yet) and saves unless dry-run. */
export function importSourceResolutions(text, store, { dryRun, by }) {
  const preview = previewResolutions(text, store ? store.activeTexts() : []);
  if (!dryRun && store) store.save(preview.entries.filter((entry) => entry.status === "save"), by);
  return reportLines(preview, dryRun);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.error) {
    console.error(options.error);
    process.exit(2);
  }
  const text = await readFile(resolve(options.file), "utf8");
  const dataDirectory = process.env.PORTAL_DATA_DIR ?? join(import.meta.dirname, "..", ".local-data");
  const path = join(dataDirectory, "source-resolutions.sqlite");
  // A dry run never creates the database; with none yet, nothing is stored to compare against.
  if (options.dryRun && !existsSync(path)) {
    for (const line of importSourceResolutions(text, null, options)) console.log(line);
    return;
  }
  mkdirSync(dataDirectory, { recursive: true });
  const store = openSourceResolutionStore(path);
  try {
    for (const line of importSourceResolutions(text, store, options)) console.log(line);
  } finally {
    store.close();
  }
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) await main();
