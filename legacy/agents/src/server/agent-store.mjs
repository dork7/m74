// Stores agent instructions and selected checks. Customer IDs and API responses never enter this database.
import { DatabaseSync } from "node:sqlite";

const agentId = (number) => `AGENT-${String(number).padStart(4, "0")}`;
const agentNumber = (id) => {
  const match = /^AGENT-(\d{4,})$/.exec(id ?? "");
  const number = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(number) && number > 0 ? number : null;
};
const toAgent = (row) => row && ({
  id: agentId(row.id), name: row.name, description: row.description,
  source: row.source, checks: JSON.parse(row.checks), active: Boolean(row.active),
  createdAt: row.created_at, createdBy: row.created_by, updatedAt: row.updated_at, updatedBy: row.updated_by,
});

export function openAgentStore(path) {
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS agents (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        source TEXT NOT NULL,
        checks TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        created_at TEXT NOT NULL,
        created_by TEXT NOT NULL,
        updated_at TEXT,
        updated_by TEXT
      ) STRICT;
    `);
    const fields = "id, name, description, source, checks, active, created_at, created_by, updated_at, updated_by";
    const list = db.prepare(`SELECT ${fields} FROM agents ORDER BY id DESC`);
    const active = db.prepare(`SELECT ${fields} FROM agents WHERE active = 1 ORDER BY id`);
    const byId = db.prepare(`SELECT ${fields} FROM agents WHERE id = ?`);
    const insert = db.prepare("INSERT INTO agents(name, description, source, checks, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)");
    const update = db.prepare("UPDATE agents SET name = ?, description = ?, source = ?, checks = ?, updated_at = ?, updated_by = ? WHERE id = ? AND active = 1");
    const deactivate = db.prepare("UPDATE agents SET active = 0, updated_at = ?, updated_by = ? WHERE id = ? AND active = 1");
    return {
      list: () => list.all().map(toAgent),
      active: () => active.all().map(toAgent),
      get: (id) => toAgent(byId.get(agentNumber(id))) ?? null,
      add(definition, by) {
        const row = insert.run(definition.name, definition.description, definition.source, JSON.stringify(definition.checks), new Date().toISOString(), by);
        return toAgent(byId.get(Number(row.lastInsertRowid)));
      },
      edit(id, definition, by) {
        const number = agentNumber(id);
        if (!number) return null;
        const changed = update.run(definition.name, definition.description, definition.source, JSON.stringify(definition.checks), new Date().toISOString(), by, number).changes;
        return changed ? toAgent(byId.get(number)) : null;
      },
      deactivate(id, by) {
        const number = agentNumber(id);
        return number && deactivate.run(new Date().toISOString(), by, number).changes ? toAgent(byId.get(number)) : null;
      },
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
