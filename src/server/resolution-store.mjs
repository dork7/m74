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
    createdAt: row.created_at,
    active: Boolean(row.active),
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
    `);
    const columns = "id, issue, resolution, service, source_case, created_at, active";
    const list = db.prepare(`SELECT ${columns} FROM resolved_issues ORDER BY id DESC`);
    const active = db.prepare(`
      SELECT ${columns}, search_text, embed_model, issue_embedding, resolution_embedding
      FROM resolved_issues WHERE active = 1 ORDER BY id
    `);
    const byIds = (count) => db.prepare(`SELECT ${columns} FROM resolved_issues WHERE id IN (${Array(count).fill("?").join(", ")})`);
    const insert = db.prepare(`
      INSERT INTO resolved_issues(issue, search_text, resolution, service, source_case, created_at, embed_model, issue_embedding, resolution_embedding)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const embed = db.prepare("UPDATE resolved_issues SET embed_model = ?, issue_embedding = ?, resolution_embedding = ? WHERE id = ?");
    const deactivate = db.prepare("UPDATE resolved_issues SET active = 0 WHERE id = ? AND active = 1");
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
          entry.issue, entry.searchText, entry.resolution, entry.service ?? null, entry.sourceCase ?? null,
          new Date().toISOString(),
          vectors ? vectors.model : null,
          vectors ? toBlob(vectors.issue) : null,
          vectors ? toBlob(vectors.resolution) : null,
        );
        return resolutionId(Number(lastInsertRowid));
      },
      setVectors(id, model, issueVector, resolutionVector) {
        embed.run(model, toBlob(issueVector), toBlob(resolutionVector), resolutionNumber(id) ?? -1);
      },
      deactivate: (id) => deactivate.run(resolutionNumber(id) ?? -1).changes > 0,
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
