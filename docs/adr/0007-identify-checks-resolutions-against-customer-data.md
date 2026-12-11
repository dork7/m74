# Identify checks resolutions against customer data with the local model

## Context

Identify issue finds the Source resolution that answers a pasted issue, but many resolutions make a claim about the customer that only their records can settle: "the PoD card is expired", "no permit is linked", "the replacement limit of 3 is reached". ADR 0006 kept customer records away from this flow. The owner decided on 2026-12-11 that the local model may read the customer's records to check a resolution (settling issue #20 for this flow), rather than having the model only plan a check that code runs.

## Decision

For one Source resolution at a time, the server looks up every Emirates ID, permit application ID and plate written in the issue (the existing issue lookup, without attachments). `src/server/check-data.ts` minimizes the records before the model sees them:

- attachment, photo and document fields are dropped;
- fields that identify or contact a person (names, phone, email, address, Emirates ID, card and chassis numbers) are reduced to `[PROVIDED]` or `[EMPTY]`;
- identifiers left in other values are masked as in ADR 0001;
- each date is marked "before today", "today" or "after today" against the UAE date, so the model never compares dates;
- records are referred to as R1, R2…, never by their labels, which name the customer.

Only the local model on 127.0.0.1 receives the masked issue, the resolution and these records. It answers supports, contradicts or cannot-check, citing record, field and value. The server confirms every cited value against the minimized record; a verdict with no confirmed evidence is shown as "Couldn't confirm with customer data". The result goes to the signed-in agent only and is never stored or logged.

This supersedes ADR 0006's "never sends permit or customer records" for this check only. The finder, fit check, analysis and simplify steps still receive no customer records.

## Consequences

The agent sees evidence such as `expiryDate = 16/04/2025 — card is expired · Confirmed in data`. The best match from the analysis is checked automatically; other cards on request. Without identifiers in the issue nothing is looked up and the model isn't called. Records over 12,000 characters are refused rather than truncated. `tests/llm-boundary.test.mjs` proves no raw identifier, name, card number or vehicle owner reaches the model.
