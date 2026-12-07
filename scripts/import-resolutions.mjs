#!/usr/bin/env node
// One-time import of past issue/resolution pairs into the resolution finder.
// Usage: npm run import:resolutions -- path/to/file.csv [--dry-run] [--by <username>]
// Imported entries are attributed to --by (a portal username), or to "csv-import" when omitted.
// Columns (header row required, any order): issue, resolution, and optionally service, case.
import { readFile } from "node:fs/promises";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import * as localModels from "../src/server/ollama-local.mjs";
import { withSearchTerms } from "../src/server/text-scoring.ts";
import { createResolutionService } from "../src/server/resolution-service.ts";
import { openResolutionStore } from "../src/server/resolution-store.mjs";

/** Minimal RFC 4180 parser: quoted fields, doubled quotes, and newlines inside quotes. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  const source = text.replace(/^﻿/, "");
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') { field += '"'; i++; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && field === "") quoted = true;
    else if (char === ",") { row.push(field); field = ""; }
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += char;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((cells) => cells.some((cell) => cell.trim()));
}

export async function importResolutions(rows, service, existing, log = console.log) {
  const [header, ...records] = rows;
  const columns = Object.fromEntries((header ?? []).map((name, index) => [name.trim().toLowerCase(), index]));
  if (columns.issue === undefined || columns.resolution === undefined) {
    throw new Error("The CSV needs a header row with 'issue' and 'resolution' columns (optional: 'service', 'case', 'incident').");
  }
  const seen = new Set(existing.map((entry) => `${entry.issue}\u0000${entry.resolution}`));
  const summary = { imported: 0, skipped: 0, duplicates: 0, withoutVectors: 0 };
  for (const [index, cells] of records.entries()) {
    const value = (name) => (columns[name] === undefined ? "" : (cells[columns[name]] ?? "").trim());
    const issue = value("issue");
    const resolution = value("resolution");
    const sourceCase = value("case");
    const incident = value("incident");
    if (!issue || !resolution || issue.length > 4000 || resolution.length > 2000 ||
        (sourceCase && !/^[A-Za-z]{2,4}[0-9]{6,}$/.test(sourceCase)) || (incident && !/^INC[0-9]{4,12}$/i.test(incident))) {
      summary.skipped++;
      log(`Row ${index + 2}: skipped (missing text, too long, or invalid case or incident number).`);
      continue;
    }
    if (!service) { summary.imported++; continue; }
    const { id, embedded, key } = await service.add({ issue, resolution, service: value("service") || undefined, sourceCase: sourceCase || undefined, incident: incident || undefined }, seen);
    if (!id) { summary.duplicates++; log(`Row ${index + 2}: skipped (already saved).`); continue; }
    if (!embedded) summary.withoutVectors++;
    seen.add(key);
    summary.imported++;
  }
  return summary;
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const byIndex = args.indexOf("--by");
  const by = byIndex >= 0 ? args[byIndex + 1] : "csv-import";
  const file = args.find((arg, index) => !arg.startsWith("--") && (byIndex < 0 || index !== byIndex + 1));
  if (!file) {
    console.error("Usage: npm run import:resolutions -- path/to/file.csv [--dry-run] [--by <username>]");
    process.exit(2);
  }
  const rows = parseCsv(await readFile(resolve(file), "utf8"));
  const dataDirectory = process.env.PORTAL_DATA_DIR ?? join(import.meta.dirname, "..", ".local-data");
  mkdirSync(dataDirectory, { recursive: true });
  const store = openResolutionStore(join(dataDirectory, "resolved-issues.sqlite"));
  try {
    // Same expansions and vector labels as the portal, so imported entries aren't re-embedded on first search.
    const resolutions = createResolutionService(store, withSearchTerms(localModels));
    const adder = dryRun ? null : {
      async add(entry, seen) {
        const preview = resolutions.preview(entry);
        const key = `${preview.issue}\u0000${preview.resolution}`;
        if (seen.has(key)) return { id: null };
        return { ...(await resolutions.add(entry, by)), key };
      },
    };
    const summary = await importResolutions(rows, adder, store.list());
    console.log(dryRun
      ? `Dry run: ${summary.imported} rows would be imported, ${summary.skipped} skipped.`
      : `Imported ${summary.imported}, skipped ${summary.skipped} invalid and ${summary.duplicates} duplicate rows.` +
        (summary.withoutVectors ? ` ${summary.withoutVectors} were saved without embeddings (Ollama unavailable); the next lookup embeds them.` : ""));
  } finally {
    store.close();
  }
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) await main();
