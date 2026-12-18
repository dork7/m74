# Spec (v2): Raw issue and data to the local model on the diagnosis path

Status: draft, split out of the [knowledge-base diagnosis spec](kb-diagnosis.md) on 2026-12-10 to be worked on separately. Tickets carry the `v2` label.

## Problem

`CLAUDE.md` and ADR 0001 say only masked text reaches a model, and `tests/llm-boundary.test.mjs` fails if a raw identifier does. The diagnosis flow works best when the model reads the issue as written and the full fetched data. It can then pull out the plate, source and category itself, and compare them with the AD Police / ZHO / PoD responses.

## Decision to record

A new ADR, numbered after 0005: **on the diagnosis path only**, the local model on `127.0.0.1` may receive:
- the raw pasted issue, and
- the fetched vehicle, permit and PoD data, with attachment fields withheld.

Everything else is unchanged:
- Stored text is still masked.
- Nothing from a Diagnosis is stored or logged.
- Every other model call (search, embeddings, Suggested wording, fit check, distillation) still receives only masked text.
- No model outside `127.0.0.1`.

The extra risk is small, because ADR 0002 already sends Emirates IDs, names and plates to the local model through Rule AI checks. It is still a change to a project-wide rule, so it is recorded on its own.

## Changes

1. **ADR:** write it, link it from ADR 0001, and update the `CLAUDE.md` privacy rules to name the exception.
2. **Boundary test:** `tests/llm-boundary.test.mjs` *allows* raw identifiers on the diagnosis endpoint, still *refuses* them on every other model call, and fails if any model call leaves `127.0.0.1`.
3. **Input extraction by the model:** the model extracts the inputs (plate number, source, category or kind, colour, application ID) from the raw issue. Before any API call, the server confirms each extracted value appears in the pasted text (same idea as `confirmApplicationIds`). The existing patterns in `issue-text.ts` remain as a cross-check. A value that can't be confirmed is not looked up, and the Diagnosis reports *Missing details*.
4. **Display:** the model's reasons may contain identifiers. They are shown only to the signed-in agent and never stored.

## Depends on

The owner resolving the conflict with #9 / ADR 0005 noted in the main spec.
