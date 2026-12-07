import { DatabaseSync } from "node:sqlite";

export function resolutionId(number) {
  return `RES-${String(number).padStart(4, "0")}`;
}

export function resolutionNumber(id) {
  const match = typeof id === "string" ? /^RES-([0-9]{4,})$/.exec(id) : null;
  const number = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

function toIssue(row) {
  return {
    id: resolutionId(row.id),
    issue: row.issue,
    resolution: row.resolution,
    service: row.service,
    sourceCase: row.source_case,
    incident: row.incident ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at ?? null,
    active: Boolean(row.active),
    createdBy: row.created_by ?? null,
    updatedBy: row.updated_by ?? null,
    deactivatedBy: row.deactivated_by ?? null,
    deactivatedAt: row.deactivated_at ?? null,
  };
}

function toVector(blob) {
  return blob ? new Float32Array(blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength)) : null;
}

function toBlob(vector) {
  return new Uint8Array(Float32Array.from(vector).buffer);
}

export function openResolutionStore(path) {
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS resolved_issues (
        id INTEGER PRIMARY KEY,
        issue TEXT NOT NULL,
        search_text TEXT NOT NULL,
        resolution TEXT NOT NULL,
        service TEXT,
        source_case TEXT,
        created_at TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        embed_model TEXT,
        issue_embedding BLOB,
        resolution_embedding BLOB
      ) STRICT;
      CREATE TABLE IF NOT EXISTS resolution_edits (
        resolved_issue_id INTEGER NOT NULL REFERENCES resolved_issues(id),
        previous_resolution TEXT NOT NULL,
        edited_at TEXT NOT NULL
      ) STRICT;
    `);
    // Columns added after the first release of the finder; older databases gain them here.
    for (const [table, column] of [
      ["resolved_issues", "updated_at"], ["resolved_issues", "created_by"], ["resolved_issues", "updated_by"],
      ["resolved_issues", "deactivated_by"], ["resolved_issues", "deactivated_at"], ["resolution_edits", "edited_by"],
      ["resolved_issues", "incident"],
    ]) {
      if (!db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`).get(column)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
      }
    }
    const columns = "id, issue, resolution, service, source_case, incident, created_at, updated_at, active, created_by, updated_by, deactivated_by, deactivated_at";
    const list = db.prepare(`SELECT ${columns} FROM resolved_issues ORDER BY id DESC`);
    const active = db.prepare(`
      SELECT ${columns}, search_text, embed_model, issue_embedding, resolution_embedding
      FROM resolved_issues WHERE active = 1 ORDER BY id
    `);
    const byIds = (count) => db.prepare(`SELECT ${columns} FROM resolved_issues WHERE id IN (${Array(count).fill("?").join(", ")})`);
    const insert = db.prepare(`
      INSERT INTO resolved_issues(issue, search_text, resolution, service, source_case, incident, created_at, embed_model, issue_embedding, resolution_embedding, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const embed = db.prepare("UPDATE resolved_issues SET embed_model = ?, issue_embedding = ?, resolution_embedding = ? WHERE id = ?");
    const deactivate = db.prepare("UPDATE resolved_issues SET active = 0, deactivated_by = ?, deactivated_at = ? WHERE id = ? AND active = 1");
    const current = db.prepare("SELECT resolution FROM resolved_issues WHERE id = ? AND active = 1");
    const recordEdit = db.prepare("INSERT INTO resolution_edits(resolved_issue_id, previous_resolution, edited_at, edited_by) VALUES (?, ?, ?, ?)");
    const updateResolution = db.prepare(`
      UPDATE resolved_issues SET resolution = ?, updated_at = ?, updated_by = ?, embed_model = COALESCE(?, embed_model),
        resolution_embedding = ? WHERE id = ?
    `);
    const history = db.prepare(`
      SELECT previous_resolution AS previousResolution, edited_at AS editedAt, edited_by AS editedBy
      FROM resolution_edits WHERE resolved_issue_id = ? ORDER BY rowid
    `);
    const services = db.prepare(`
      SELECT service FROM resolved_issues WHERE service IS NOT NULL AND active = 1 GROUP BY service ORDER BY service
    `);

    return {
      list: () => list.all().map(toIssue),
      services: () => services.all().map((row) => row.service),
      /** Active issues with their search text and stored vectors, for scoring. */
      active: () => active.all().map((row) => ({
        ...toIssue(row),
        searchText: row.search_text,
        embedModel: row.embed_model,
        issueVector: toVector(row.issue_embedding),
        resolutionVector: toVector(row.resolution_embedding),
      })),
      get(ids) {
        const numbers = ids.map(resolutionNumber).filter((number) => number !== undefined);
        return numbers.length ? byIds(numbers.length).all(...numbers).map(toIssue) : [];
      },
      add(entry, vectors) {
        const { lastInsertRowid } = insert.run(
          entry.issue, entry.searchText, entry.resolution, entry.service ?? null, entry.sourceCase ?? null, entry.incident ?? null,
          new Date().toISOString(),
          vectors ? vectors.model : null,
          vectors ? toBlob(vectors.issue) : null,
          vectors ? toBlob(vectors.resolution) : null,
          entry.createdBy ?? null,
        );
        return resolutionId(Number(lastInsertRowid));
      },
      setVectors(id, model, issueVector, resolutionVector) {
        embed.run(model, toBlob(issueVector), toBlob(resolutionVector), resolutionNumber(id) ?? -1);
      },
      deactivate: (id, by = null) => deactivate.run(by, new Date().toISOString(), resolutionNumber(id) ?? -1).changes > 0,
      /**
       * Replaces an active entry's resolution and keeps the previous text in resolution_edits.
       * Without a vector, the resolution embedding is cleared so the next lookup re-embeds it.
       */
      editResolution(id, resolution, vector, by = null) {
        const number = resolutionNumber(id) ?? -1;
        db.exec("BEGIN IMMEDIATE");
        try {
          const row = current.get(number);
          if (!row) {
            db.exec("ROLLBACK");
            return undefined;
          }
          const editedAt = new Date().toISOString();
          if (row.resolution !== resolution) {
            recordEdit.run(number, row.resolution, editedAt, by);
            updateResolution.run(resolution, editedAt, by, vector ? vector.model : null, vector ? toBlob(vector.resolution) : null, number);
          }
          db.exec("COMMIT");
          return { id, resolution, updatedAt: row.resolution !== resolution ? editedAt : null };
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      },
      history: (id) => history.all(resolutionNumber(id) ?? -1),
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
