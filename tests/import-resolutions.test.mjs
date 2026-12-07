import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { importResolutions, parseCsv } from "../scripts/import-resolutions.mjs";

it("parses quoted fields, doubled quotes, newlines, CRLF and a BOM", () => {
  const csv = '﻿issue,resolution\r\n"Dear Team,\nCannot add ""Dubai"" plate",Not allowed\r\n\r\nPlain,Text\n';
  expect(parseCsv(csv)).toEqual([
    ["issue", "resolution"],
    ['Dear Team,\nCannot add "Dubai" plate', "Not allowed"],
    ["Plain", "Text"],
  ]);
});

it("imports valid rows, skips invalid and duplicate rows, and needs the two required columns", async () => {
  const add = vi.fn(async (entry, seen) => {
    const key = `${entry.issue}\u0000${entry.resolution}`;
    return seen.has(key) ? { id: null } : { id: "RES-0001", embedded: entry.issue !== "No vectors", key };
  });
  const rows = [
    ["Case", "Resolution", "Issue", "Service", "Incident"],
    ["CD0878112", "Not allowed", "Cannot add Dubai plate", "POD Parking Permit", "INC33234"],
    ["", "Not allowed", "Cannot add Dubai plate", "", ""],
    ["bad case", "Text", "Issue", "", ""],
    ["", "", "Issue without resolution", "", ""],
    ["", "Text", "No vectors", "", ""],
    ["", "Already", "Saved before", "", ""],
    ["", "Text", "Bad incident", "", "INC12"],
  ];
  const log = vi.fn();
  const summary = await importResolutions(rows, { add }, [{ issue: "Saved before", resolution: "Already" }], log);
  expect(summary).toEqual({ imported: 2, skipped: 3, duplicates: 2, withoutVectors: 1 });
  expect(add).toHaveBeenCalledWith(
    { issue: "Cannot add Dubai plate", resolution: "Not allowed", service: "POD Parking Permit", sourceCase: "CD0878112", incident: "INC33234" },
    expect.any(Set),
  );
  await expect(importResolutions([["text", "answer"]], { add }, [])).rejects.toThrow("'issue' and 'resolution'");
});

it("runs end to end against a temporary data directory", async () => {
  const directory = await mkdtemp(join(tmpdir(), "import-cli-"));
  try {
    const csv = join(directory, "pairs.csv");
    const { writeFile } = await import("node:fs/promises");
    await writeFile(csv, 'issue,resolution\n"Cannot add Dubai plate S-90569-DUBAI",Not allowed\n"Cannot add Dubai plate S-90569-DUBAI",Not allowed\n');
    const { execFile } = await import("node:child_process");
    const output = await new Promise((resolve, reject) => execFile(process.execPath, ["scripts/import-resolutions.mjs", csv], {
      env: { ...process.env, PORTAL_DATA_DIR: directory, PORTAL_OLLAMA_PORT: "9" },
    }, (error, stdout) => (error ? reject(error) : resolve(stdout))));
    expect(output).toContain("Imported 1, skipped 0 invalid and 1 duplicate rows. 1 were saved without embeddings");
    const { openResolutionStore } = await import("../src/server/resolution-store.mjs");
    const store = openResolutionStore(join(directory, "resolved-issues.sqlite"));
    expect(store.list().map(({ issue, createdBy }) => [issue, createdBy])).toEqual([["Cannot add Dubai plate [PLATE]", "csv-import"]]);
    store.close();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
