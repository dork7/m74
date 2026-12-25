// SQLite store for rules. Search text is prepared separately; descriptions are stored as written.
// Databases created before conditions were removed keep an unused, always-null "condition" column.
import { DatabaseSync } from "node:sqlite";
import { isRuleTopic, readSteps } from "../rule-steps.ts";

export function ruleId(number) {
  return `RULE-${String(number).padStart(4, "0")}`;
}

export function ruleNumber(id) {
  const match = typeof id === "string" ? /^RULE-([0-9]{4,})$/.exec(id) : null;
  const number = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

function parseAiData(json) {
  try {
    const value = JSON.parse(json ?? "[]");
    return Array.isArray(value) ? value.filter((source) => source === "permit" || source === "pod") : [];
  } catch {
    return [];
  }
}

function parseSteps(json) {
  try {
    return json == null ? null : readSteps(JSON.parse(json));
  } catch {
    return null;
  }
}

const dateChecks = new Set(["not-dated", "answered-no", "unconfirmed"]);

function toRule(row) {
  const topic = isRuleTopic(row.topic) ? row.topic : null;
  return {
    id: ruleId(row.id),
    title: row.title,
    appliesWhen: row.applies_when ?? null,
    message: row.message,
    service: row.service ?? null,
    aiData: parseAiData(row.ai_data),
    topic,
    steps: topic ? parseSteps(row.steps) : null,
    dateCheck: dateChecks.has(row.date_check) ? row.date_check : null,
    active: Boolean(row.active),
    createdAt: row.created_at,
    createdBy: row.created_by ?? null,
    updatedAt: row.updated_at ?? null,
    updatedBy: row.updated_by ?? null,
    deactivatedAt: row.deactivated_at ?? null,
    deactivatedBy: row.deactivated_by ?? null,
  };
}

const toVector = (blob) => (blob ? new Float32Array(blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength)) : null);
const toBlob = (vector) => new Uint8Array(Float32Array.from(vector).buffer);

export function openRuleStore(path) {
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS rules (
        id INTEGER PRIMARY KEY,
        title TEXT NOT NULL,
        applies_when TEXT,
        search_text TEXT NOT NULL DEFAULT '',
        message TEXT NOT NULL,
        service TEXT,
        active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        created_at TEXT NOT NULL,
        created_by TEXT,
        updated_at TEXT,
        updated_by TEXT,
        deactivated_at TEXT,
        deactivated_by TEXT,
        embed_model TEXT,
        embedding BLOB
      ) STRICT;
    `);
    // Keep pre-ADR 0005 rules valid with null topic and steps, and rules saved before the date check with a null one.
    db.exec("BEGIN IMMEDIATE");
    const hasColumn = db.prepare("SELECT 1 FROM pragma_table_info('rules') WHERE name = ?");
    for (const column of ["ai_data", "topic", "steps", "date_check"]) {
      if (!hasColumn.get(column)) db.exec(`ALTER TABLE rules ADD COLUMN ${column} TEXT`);
    }
    db.exec("COMMIT");
    const columns = "id, title, applies_when, message, service, ai_data, topic, steps, date_check, active, created_at, created_by, updated_at, updated_by, deactivated_at, deactivated_by";
    const list = db.prepare(`SELECT ${columns} FROM rules ORDER BY id DESC`);
    const active = db.prepare(`SELECT ${columns}, search_text, embed_model, embedding FROM rules WHERE active = 1 ORDER BY id`);
    const insert = db.prepare(`
      INSERT INTO rules(title, applies_when, search_text, message, service, ai_data, topic, steps, date_check, created_at, created_by, embed_model, embedding)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const update = db.prepare(`
      UPDATE rules SET title = ?, applies_when = ?, search_text = ?, message = ?, service = ?, ai_data = ?,
        topic = ?, steps = ?, date_check = ?,
        updated_at = ?, updated_by = ?, embed_model = ?, embedding = ?
      WHERE id = ? AND active = 1 AND (steps IS NULL OR ?)
      RETURNING ${columns}
    `);
    const byId = db.prepare(`SELECT ${columns} FROM rules WHERE id = ?`);
    const embed = db.prepare("UPDATE rules SET embed_model = ?, embedding = ? WHERE id = ?");
    // Only a rule's re-check sets this, and only while it is unchanged since it was read.
    const recordDateCheck = db.prepare("UPDATE rules SET date_check = ? WHERE id = ? AND date_check IS NULL AND title = ? AND applies_when IS ?");
    const deactivate = db.prepare("UPDATE rules SET active = 0, deactivated_by = ?, deactivated_at = ? WHERE id = ? AND active = 1");
    const fields = (entry) => [
      entry.title, entry.appliesWhen ?? null, entry.searchText ?? "", entry.message, entry.service ?? null,
      JSON.stringify(entry.aiData ?? []), entry.topic ?? null, entry.steps ? JSON.stringify(entry.steps) : null,
      entry.steps && dateChecks.has(entry.dateCheck) ? entry.dateCheck : null,
    ];

    return {
      list: () => list.all().map(toRule),
      /** Active rules with their search text and stored vector, for matching. */
      active: () => active.all().map((row) => ({
        ...toRule(row), searchText: row.search_text, embedModel: row.embed_model, vector: toVector(row.embedding),
      })),
      add(entry, vector) {
        const { lastInsertRowid } = insert.run(
          ...fields(entry), new Date().toISOString(), entry.createdBy ?? null,
          vector ? vector.model : null, vector ? toBlob(vector.values) : null,
        );
        return ruleId(Number(lastInsertRowid));
      },
      /** Replaces an active rule's content; returns the updated rule, or undefined when it's missing or inactive. */
      update(id, entry, vector, by) {
        const number = ruleNumber(id);
        if (number === undefined) return undefined;
        const row = update.get(
          ...fields(entry), new Date().toISOString(), by ?? null,
          vector ? vector.model : null, vector ? toBlob(vector.values) : null, number, entry.steps ? 1 : 0,
        );
        if (row) return toRule(row);
        const current = byId.get(number);
        if (current?.active && current.steps !== null && !entry.steps) throw new Error("steps-required");
        return undefined;
      },
      setVector(id, model, values) {
        const number = ruleNumber(id);
        if (number !== undefined) embed.run(model, toBlob(values), number);
      },
      /** Records the re-check of a rule saved before the date check, unless it was edited since `rule` was read. */
      setDateCheck(rule, dateCheck) {
        const number = ruleNumber(rule.id);
        if (number !== undefined && dateChecks.has(dateCheck)) recordDateCheck.run(dateCheck, number, rule.title, rule.appliesWhen ?? null);
      },
      deactivate(id, by) {
        const number = ruleNumber(id);
        return number !== undefined && deactivate.run(by ?? null, new Date().toISOString(), number).changes > 0;
      },
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
