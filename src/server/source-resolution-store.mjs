import { DatabaseSync } from "node:sqlite";

const idFor = (number) => "SRC-" + String(number).padStart(4, "0");
const numberFor = (id) => {
  const match = typeof id === "string" ? /^SRC-([0-9]{4,})$/.exec(id) : null;
  const number = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
};
const columns = "id, embedding_model, embedding, text, match_text, issue_type, when_text, check_text, outcome, explanation, active, created_at, created_by, deactivated_at, deactivated_by";
const toEntry = (row) => ({
  id: idFor(row.id), text: row.text, matchText: row.match_text ?? null,
  embedModel: row.embedding_model, vector: row.embedding ? Float32Array.from(JSON.parse(row.embedding)) : null,
  fields: row.issue_type === null ? null : { issueType: row.issue_type, when: row.when_text, check: row.check_text, outcome: row.outcome, explanation: row.explanation },
  active: Boolean(row.active), createdAt: row.created_at, createdBy: row.created_by,
  deactivatedAt: row.deactivated_at, deactivatedBy: row.deactivated_by,
});

export function openSourceResolutionStore(path) {
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout = 5000; CREATE TABLE IF NOT EXISTS source_resolutions (id INTEGER PRIMARY KEY, text TEXT NOT NULL, issue_type TEXT, when_text TEXT, check_text TEXT, outcome TEXT, explanation TEXT, active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)), created_at TEXT NOT NULL, created_by TEXT NOT NULL, deactivated_at TEXT, deactivated_by TEXT) STRICT;");
    const existing = db.prepare("PRAGMA table_info(source_resolutions)").all().map((column) => column.name);
    if (!existing.includes("embedding_model")) db.exec("ALTER TABLE source_resolutions ADD COLUMN embedding_model TEXT");
    if (!existing.includes("embedding")) db.exec("ALTER TABLE source_resolutions ADD COLUMN embedding TEXT");
    if (!existing.includes("match_text")) db.exec("ALTER TABLE source_resolutions ADD COLUMN match_text TEXT");
    const list = db.prepare("SELECT " + columns + " FROM source_resolutions ORDER BY id DESC");
    const active = db.prepare("SELECT " + columns + " FROM source_resolutions WHERE active = 1 ORDER BY id");
    const get = db.prepare("SELECT " + columns + " FROM source_resolutions WHERE id = ? AND active = 1");
    const setVector = db.prepare("UPDATE source_resolutions SET embedding_model = ?, embedding = ? WHERE id = ? AND active = 1");
    // A new match text invalidates the cached embedding, which is built from it.
    const setMatchText = db.prepare("UPDATE source_resolutions SET match_text = ?, embedding_model = NULL, embedding = NULL WHERE id = ? AND active = 1");
    const insert = db.prepare("INSERT INTO source_resolutions (text, match_text, issue_type, when_text, check_text, outcome, explanation, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    const deactivate = db.prepare("UPDATE source_resolutions SET active = 0, deactivated_at = ?, deactivated_by = ? WHERE id = ? AND active = 1");
    return {
      list: () => list.all().map((row) => { const { embedModel, vector, ...entry } = toEntry(row); return entry; }),
      activeTexts: () => active.all().map((row) => row.text),
      active: () => active.all().map(toEntry),
      get: (id) => { const number = numberFor(id); return number === undefined ? null : (get.get(number) ? toEntry(get.get(number)) : null); },
      setVector: (id, model, vector) => { const number = numberFor(id); if (number !== undefined) setVector.run(model, JSON.stringify(vector), number); },
      setMatchText(id, matchText) {
        const number = numberFor(id);
        return number !== undefined && setMatchText.run(matchText, number).changes > 0;
      },
      save(entries, by) {
        const createdAt = new Date().toISOString();
        const ids = [];
        db.exec("BEGIN");
        try {
          for (const entry of entries) {
            const fields = entry.fields;
            const result = insert.run(entry.text, entry.matchText ?? null, fields?.issueType ?? null, fields?.when ?? null, fields?.check ?? null,
              fields?.outcome ?? null, fields?.explanation ?? null, createdAt, by);
            ids.push(idFor(Number(result.lastInsertRowid)));
          }
          db.exec("COMMIT");
          return ids;
        } catch (error) { db.exec("ROLLBACK"); throw error; }
      },
      deactivate(id, by) {
        const number = numberFor(id);
        return number !== undefined && deactivate.run(new Date().toISOString(), by, number).changes > 0;
      },
      close: () => db.close(),
    };
  } catch (error) { db.close(); throw error; }
}
