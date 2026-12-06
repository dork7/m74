import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

export function createReceiptProof() {
  const key = randomBytes(32);
  function sign(sessionId, receipt) {
    return createHmac("sha256", key).update(JSON.stringify([sessionId, receipt])).digest("hex");
  }
  return {
    sign,
    verifies(sessionId, receipt, proof) {
      return receipt && typeof proof === "string" && /^[a-f0-9]{64}$/.test(proof) &&
        timingSafeEqual(Buffer.from(proof, "hex"), Buffer.from(sign(sessionId, receipt), "hex"));
    },
  };
}

export function openVerificationStore(path) {
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS human_reviews (
        receipt_id TEXT PRIMARY KEY,
        original_outcome TEXT NOT NULL,
        rule_id TEXT,
        created_at TEXT NOT NULL,
        disposition TEXT NOT NULL,
        note TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS correction_examples (
        receipt_id TEXT PRIMARY KEY,
        original_outcome TEXT NOT NULL,
        rule_id TEXT,
        created_at TEXT NOT NULL,
        polarity TEXT NOT NULL CHECK (polarity IN ('POSITIVE', 'NEGATIVE')),
        example TEXT NOT NULL,
        expected_handling TEXT NOT NULL
      ) STRICT;
    `);
    const reference = `receipt_id AS receiptId, original_outcome AS originalOutcome,
      rule_id AS ruleId, created_at AS createdAt`;
    const reviewColumns = `${reference}, disposition, note`;
    const correctionColumns = `${reference}, polarity, example, expected_handling AS expectedHandling`;
    const listReviews = db.prepare(`SELECT ${reviewColumns} FROM human_reviews ORDER BY created_at DESC`);
    const listCorrections = db.prepare(`SELECT ${correctionColumns} FROM correction_examples ORDER BY created_at DESC`);
    const getReview = db.prepare(`SELECT ${reviewColumns} FROM human_reviews WHERE receipt_id = ?`);
    const getCorrection = db.prepare(`SELECT ${correctionColumns} FROM correction_examples WHERE receipt_id = ?`);
    const insertReview = db.prepare(`
      INSERT INTO human_reviews VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(receipt_id) DO NOTHING
    `);
    const insertCorrection = db.prepare(`
      INSERT INTO correction_examples VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(receipt_id) DO NOTHING
    `);

    return {
      list: () => ({ reviews: listReviews.all(), corrections: listCorrections.all() }),
      review(receipt, disposition, note) {
        insertReview.run(receipt.id, receipt.outcome, receipt.rule?.id ?? null, new Date().toISOString(), disposition, note);
        const record = getReview.get(receipt.id);
        return record.disposition === disposition && record.note === note ? record : undefined;
      },
      approveExample(receipt, polarity, example, expectedHandling) {
        insertCorrection.run(receipt.id, receipt.outcome, receipt.rule?.id ?? null, new Date().toISOString(), polarity, example, expectedHandling);
        const record = getCorrection.get(receipt.id);
        return record.polarity === polarity && record.example === example && record.expectedHandling === expectedHandling
          ? record : undefined;
      },
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
