import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { parseArgs } from "../scripts/import-source-resolutions.mjs";
import { openSourceResolutionStore } from "../src/server/source-resolution-store.mjs";

// Synthetic entries only.
const entries = [
  "Issue type: Renew permit\nWhen: the permit has expired\nCheck: permit status\nOutcome: Reply to the customer\nExplanation: Renew the permit for 784-0000-0000000-0 after 5 June 2027.",
  "Good morning, thank you!",
  "Ask the customer to upload a clear copy of the medical report for application PSMCD-000000001.",
  "Ask the customer to upload a clear copy of the medical report for application PSMCD-000000001 today.",
];
const secretFragments = ["784-0000-0000000-0", "PSMCD-000000001", "medical report", "Renew the permit", "Good morning"];

let directory;
beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), "import-source-")); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

function run(args) {
  return new Promise((resolve, reject) => execFile(process.execPath, ["scripts/import-source-resolutions.mjs", ...args], {
    env: { ...process.env, PORTAL_DATA_DIR: directory },
  }, (error, stdout, stderr) => (error ? reject(Object.assign(error, { stderr })) : resolve(stdout))));
}

it("prints counts and a reason per entry on --dry-run, but no entry text, and stores nothing", async () => {
  const file = join(directory, "entries.txt");
  await writeFile(file, entries.join("\n---\n"));
  const output = await run([file, "--dry-run"]);
  expect(output).toContain("Dry run: 2 to save, 1 merged, 1 skipped, 3 flagged. Nothing was saved.");
  expect(output).toMatch(/Entry 1: Ready to save\. Flagged: Identifiers masked.*Specific date/);
  expect(output).toContain("Entry 2: Skipped: empty, too short, or only a greeting");
  expect(output).toContain("Entry 4: Merged into entry 3 (near duplicate).");
  for (const fragment of secretFragments) expect(output).not.toContain(fragment);
  expect(existsSync(join(directory, "source-resolutions.sqlite"))).toBe(false);
});

it("saves masked entries attributed to --by, and skips them as duplicates on a second run", async () => {
  const file = join(directory, "entries.txt");
  await writeFile(file, entries.join("\n\n"));
  expect(await run([file, "--by", "agent.one"])).toContain("Saved 2, merged 1, skipped 1, flagged 3.");
  const second = await run([file]);
  expect(second).toContain("Saved 0, merged 0, skipped 4, flagged 3.");
  expect(second).toContain("Entry 1: Skipped: exact duplicate");
  const store = openSourceResolutionStore(join(directory, "source-resolutions.sqlite"));
  const saved = store.active();
  store.close();
  expect(saved.map((entry) => entry.createdBy)).toEqual(["agent.one", "agent.one"]);
  expect(saved[0].fields).toMatchObject({ issueType: "Renew permit", outcome: "Reply to the customer" });
  const stored = JSON.stringify(saved);
  expect(stored).toContain("[EMIRATES_ID]");
  expect(stored).toContain("[APPLICATION_ID]");
  expect(stored).not.toContain("784-0000-0000000-0");
  expect(stored).not.toContain("PSMCD-000000001");
});

it("reads the file, --dry-run and --by, defaulting the author to text-import", () => {
  expect(parseArgs(["file.txt"])).toEqual({ file: "file.txt", dryRun: false, by: "text-import" });
  expect(parseArgs(["--by", "agent.one", "file.txt", "--dry-run"])).toEqual({ file: "file.txt", dryRun: true, by: "agent.one" });
  expect(parseArgs([])).toHaveProperty("error");
  expect(parseArgs(["file.txt", "--by"])).toHaveProperty("error");
  expect(parseArgs(["a.txt", "b.txt"])).toHaveProperty("error");
});
