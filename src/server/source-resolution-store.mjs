// Source resolutions: generic, masked resolution text imported from the knowledge base owner, not tied to one case
// or service. The Rules portal reads this file read-only (rules-portal/suggest.mjs, loadResolutions).
import { DatabaseSync } from "node:sqlite";

/** Milliseconds a writer waits for another connection's lock before failing. */
const busyTimeoutMs = 5000;

const idFor = (number) => "SRC-" + String(number).padStart(4, "0");
const numberFor = (id) => {
  const match = typeof id === "string" ? /^SRC-([0-9]{4,})$/.exec(id) : null;
  const number = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
};

const columns = "id, text, issue_type, when_text, check_text, outcome, explanation, active, created_at, created_by, deactivated_at, deactivated_by";
const schema = `CREATE TABLE IF NOT EXISTS source_resolutions (
  id INTEGER PRIMARY KEY,
  text TEXT NOT NULL,
  issue_type TEXT,
  when_text TEXT,
  check_text TEXT,
  outcome TEXT,
  explanation TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  deactivated_at TEXT,
  deactivated_by TEXT
) STRICT;`;

const toEntry = (row) => ({
  id: idFor(row.id),
  text: row.text,
  fields: row.issue_type === null ? null : { issueType: row.issue_type, when: row.when_text, check: row.check_text, outcome: row.outcome, explanation: row.explanation },
  active: Boolean(row.active),
  createdAt: row.created_at,
  createdBy: row.created_by,
  deactivatedAt: row.deactivated_at,
  deactivatedBy: row.deactivated_by,
});

/**
 * Opens (creating if needed) the Source resolution store at `path`, usually `<data dir>/source-resolutions.sqlite`.
 * Callers save only entries that `previewResolutions` has already masked.
 */
export function openSourceResolutionStore(path) {
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}; ${schema}`);
    const list = db.prepare(`SELECT ${columns} FROM source_resolutions ORDER BY id DESC`);
    const active = db.prepare(`SELECT ${columns} FROM source_resolutions WHERE active = 1 ORDER BY id`);
    const get = db.prepare(`SELECT ${columns} FROM source_resolutions WHERE id = ? AND active = 1`);
    const insert = db.prepare("INSERT INTO source_resolutions (text, issue_type, when_text, check_text, outcome, explanation, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    const deactivate = db.prepare("UPDATE source_resolutions SET active = 0, deactivated_at = ?, deactivated_by = ? WHERE id = ? AND active = 1");
    const insertOne = (entry, createdAt, by) => {
      const fields = entry.fields ?? null;
      const result = insert.run(entry.text, fields?.issueType ?? null, fields?.when ?? null, fields?.check ?? null,
        fields?.outcome ?? null, fields?.explanation ?? null, createdAt, by);
      return idFor(Number(result.lastInsertRowid));
    };
    return {
      /** Every entry, newest first, including deactivated ones. */
      list: () => list.all().map(toEntry),
      /** Active entries, oldest first. */
      active: () => active.all().map(toEntry),
      activeTexts: () => active.all().map((row) => row.text),
      get(id) {
        const number = numberFor(id);
        const row = number === undefined ? undefined : get.get(number);
        return row ? toEntry(row) : null;
      },
      /** Saves `entries` ({ text, fields }) in one transaction, attributed to `by`; returns their IDs. */
      save(entries, by) {
        const createdAt = new Date().toISOString();
        db.exec("BEGIN");
        try {
          const ids = entries.map((entry) => insertOne(entry, createdAt, by));
          db.exec("COMMIT");
          return ids;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      },
      deactivate(id, by) {
        const number = numberFor(id);
        return number !== undefined && deactivate.run(new Date().toISOString(), by, number).changes > 0;
      },
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
