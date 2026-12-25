import { mkdtemp, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { openSourceResolutionStore } from "../src/server/source-resolution-store.mjs";

let directory;
beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), "source-resolutions-")); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

const fields = { issueType: "Renew permit", when: "the permit has expired", check: "permit status", outcome: "Reply to the customer", explanation: "Apply again online." };

it("adds entries, lists active ones and deactivates one", () => {
  const path = join(directory, "source-resolutions.sqlite");
  const store = openSourceResolutionStore(path);
  const ids = store.save([{ text: "Issue type: Renew permit\nWhen: the permit has expired", fields }, { text: "Clear the browser cache and download the permit again.", fields: null }], "agent.one");
  expect(ids).toEqual(["SRC-0001", "SRC-0002"]);
  expect(store.active().map(({ id, fields: saved, createdBy }) => [id, saved?.issueType ?? null, createdBy]))
    .toEqual([["SRC-0001", "Renew permit", "agent.one"], ["SRC-0002", null, "agent.one"]]);
  expect(store.deactivate("SRC-0001", "agent.two")).toBe(true);
  expect(store.deactivate("SRC-0001", "agent.two")).toBe(false);
  expect(store.deactivate("not-an-id", "agent.two")).toBe(false);
  expect(store.activeTexts()).toEqual(["Clear the browser cache and download the permit again."]);
  expect(store.get("SRC-0001")).toBeNull();
  expect(store.list()[1]).toMatchObject({ id: "SRC-0001", active: false, deactivatedBy: "agent.two" });
  store.close();

  // The columns the Rules portal reads (rules-portal/suggest.mjs, loadResolutions).
  const db = new DatabaseSync(path, { readOnly: true });
  const rows = db.prepare("SELECT issue_type, when_text, check_text, outcome, text, active FROM source_resolutions ORDER BY id").all();
  db.close();
  expect(rows.map((row) => ({ ...row }))).toEqual([
    { issue_type: "Renew permit", when_text: "the permit has expired", check_text: "permit status", outcome: "Reply to the customer", text: "Issue type: Renew permit\nWhen: the permit has expired", active: 0 },
    { issue_type: null, when_text: null, check_text: null, outcome: null, text: "Clear the browser cache and download the permit again.", active: 1 },
  ]);
});

it("saves nothing when one entry in the batch fails", () => {
  const store = openSourceResolutionStore(join(directory, "source-resolutions.sqlite"));
  expect(() => store.save([{ text: "A valid entry about permits." }, { text: null }], "agent.one")).toThrow();
  expect(store.list()).toEqual([]);
  store.close();
});
