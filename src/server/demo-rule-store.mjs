import { DatabaseSync } from "node:sqlite";
import { demoClassification, seedRules } from "../workspace-demo.ts";

const ruleColumns = "rules.id, rules.title, rules.scenario, rules.guidance, rules.required_fact, rules.active";

function ruleId(number) {
  return `DEMO-RULE-${String(number).padStart(2, "0")}`;
}

function toRule(row) {
  return {
    id: ruleId(row.id),
    classification: demoClassification,
    title: row.title,
    scenario: row.scenario,
    guidance: row.guidance,
    requiredFact: row.required_fact,
    active: Boolean(row.active),
  };
}

function initialize(db) {
  db.exec("PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE");
  try {
    if (db.prepare("PRAGMA user_version").get().user_version === 0) {
      db.exec(`
        CREATE TABLE rules (
          id INTEGER PRIMARY KEY,
          title TEXT NOT NULL,
          scenario TEXT NOT NULL,
          guidance TEXT NOT NULL,
          required_fact TEXT,
          aliases TEXT NOT NULL DEFAULT '',
          active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
        );
        CREATE VIRTUAL TABLE rules_fts USING fts5(title, aliases, content='rules', content_rowid='id');
        CREATE TRIGGER rules_insert AFTER INSERT ON rules BEGIN
          INSERT INTO rules_fts(rowid, title, aliases) VALUES (new.id, new.title, new.aliases);
        END;
        CREATE TRIGGER rules_update AFTER UPDATE OF title, aliases ON rules BEGIN
          INSERT INTO rules_fts(rules_fts, rowid, title, aliases) VALUES ('delete', old.id, old.title, old.aliases);
          INSERT INTO rules_fts(rowid, title, aliases) VALUES (new.id, new.title, new.aliases);
        END;
      `);
      const seed = db.prepare("INSERT INTO rules(title, scenario, guidance, required_fact, aliases) VALUES (?, ?, ?, ?, ?)");
      for (const rule of seedRules) {
        seed.run(rule.title, rule.scenario, rule.guidance, rule.requiredFact, rule.aliases);
      }
      db.exec("PRAGMA user_version = 1");
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function words(text) {
  return text.normalize("NFC").toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
}

function matchesPhrase(message, phrase) {
  const normalized = words(phrase).join(" ");
  if (!normalized) return false;
  if (!normalized.includes(" ")) return message === normalized;
  return ` ${message} `.includes(` ${normalized} `);
}

export function openDemoRuleStore(path) {
  const db = new DatabaseSync(path);
  try {
    initialize(db);
    const list = db.prepare(`SELECT ${ruleColumns} FROM rules ORDER BY rules.id`);
    const create = db.prepare("INSERT INTO rules(title, scenario, guidance, required_fact) VALUES (?, ?, ?, ?)");
    const edit = db.prepare(`
      UPDATE rules SET aliases = CASE WHEN title = ? AND scenario = ? THEN aliases ELSE '' END,
        title = ?, scenario = ?, guidance = ?, required_fact = ? WHERE id = ?
    `);
    const deactivate = db.prepare("UPDATE rules SET active = 0 WHERE id = ?");
    const search = db.prepare(`
      SELECT ${ruleColumns}, rules.aliases FROM rules_fts
      JOIN rules ON rules.id = rules_fts.rowid
      WHERE rules_fts MATCH ? AND rules.active = 1 ORDER BY rules.id
    `);

    return {
      list: () => list.all().map(toRule),
      create(fields) {
        const { lastInsertRowid } = create.run(fields.title, fields.scenario, fields.guidance, fields.requiredFact);
        return ruleId(lastInsertRowid);
      },
      edit(id, fields) {
        return edit.run(fields.title, fields.scenario, fields.title, fields.scenario, fields.guidance, fields.requiredFact, id).changes > 0;
      },
      deactivate: (id) => deactivate.run(id).changes > 0,
      findCandidates(message) {
        const terms = words(message);
        if (!terms.length) return [];
        const query = [...new Set(terms)].map((term) => `"${term}"`).join(" OR ");
        const normalized = terms.join(" ");
        return search.all(query).filter((row) =>
          [row.title, ...row.aliases.split("|")].some((phrase) => matchesPhrase(normalized, phrase)),
        ).map(toRule);
      },
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
