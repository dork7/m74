# Spec (v2): Knowledge-base diagnosis

Status: draft, agreed in design review on 2026-12-10. Not yet built. Tickets carry the `v2` label.

## Problem

Agents paste an issue and today get the closest past Resolved issue by text similarity (`resolution-service.ts`). Most real issues, though, can only be settled by looking at the customer's data: "I cannot add the vehicle 44949, source Abu Dhabi, category 12" is resolved by finding that AD Police has no such vehicle, or that its registration has expired. Our resolutions are generic, not tied to a service, and have no issue text attached.

## Goal

The agent only pastes the issue. The portal works out what kind of issue it is, fetches the data needed to check it, reasons over that data, and returns the matching generic resolution(s) with the evidence. When it can't, it says why.

## Concepts (to add to `GLOSSARY.md` when built)

- **Source resolution**: one generic resolution from the imported text. Masked, stored word for word, not tied to a service or to issue text.
- **Issue type**: a kind of issue (e.g. *Vehicle adding*). It says when it applies and which data sources can check it (AD Police vehicle, ZHO permit, PoD card).
- **Cause**: one known outcome of an Issue type (e.g. *No vehicle at AD Police*, *Registration expired*). A Cause and its check are defined once and may be **shared** by several Issue types (e.g. *PoD card missing*, *No permit linked*). The **resolution belongs to the pair (Issue type, Cause)**: "No permit linked" is answered one way for amend, another for renew, and another for a general enquiry. Each Cause has:
  - a **check**:
    - *by data*: a lookup is needed;
    - *by issue*: decided from the issue itself, e.g. plate source is Dubai, which business rules don't allow;
    - *unverifiable*: no API shows it, so it is shown only as a **probable cause, not checked**.
  - an **outcome kind**:
    - **Fault**: a customer message;
    - **Ask the customer**: e.g. "which permit do you mean?";
    - **Eligible, proceed**;
    - **Internal action**: shown to the agent only, never as a customer message. It has two parts:
      - an **action** from a short fixed list, e.g. *Assign to Zayed Authority customer service*;
      - an **explanation** for that team, with placeholders.

      The repeated "There's no technical issue, kindly assign the ticket to…" preamble is produced from the action and is not stored in each resolution.
- **Cause order**: an Issue type's Causes are either *ordered* (the first match wins, which is how overrides such as serviceId 7 are expressed) or *independent* (every match is shown).
- **Diagnosis**: one run of the flow below for a pasted issue. It is shown to the signed-in agent only and is never stored.
- **No-result reason**: why a Diagnosis found no Cause: *Not seen before*, *No data*, *Missing details*, *Service unavailable*, or *Data looks fine, escalate*.

## Flow

1. **Import** (`npm run import:resolutions -- file.txt [--dry-run]`): split the text into entries, then mask identifiers, drop duplicates, strip boilerplate and drop entries that aren't resolutions. The resolution text is never rewritten.
2. **Distil** (on demand, from the Agent workspace): the local model proposes an Issue type and Cause for each Source resolution, plus new Issue types and Causes where needed. Near-duplicate Source resolutions are grouped together. When two resolutions **conflict** for the same Cause, the conflict is flagged and the agent approves one or combines them; nothing is picked silently. Proposals are drafts. Any Support agent approves, edits or rejects each one, and the action is attributed to their Account. A re-run never edits approved entries; it can only propose changes. Unplaced Source resolutions stay searchable as plain text.
3. **Diagnose** (when the agent pastes an issue):
   1. The local model classifies the issue into one or more approved Issue types.
   2. It gets the inputs (plate, source, category, application ID). Until the [model boundary spec](diagnosis-model-boundary.md) is built, it receives masked text with numbered tokens (`[PLATE_1]`) and the server substitutes the real values.
   3. It calls the data tools it chooses: `lookupVehicle`, `lookupPermit`, `lookupPodCard`. The cap is **8 tool calls** per Diagnosis. There is no time limit, and the agent can press Stop.
   4. The server removes attachment fields from each response before the model sees it.
   5. The model reasons over the data and the issue and names the Causes that apply. It follows the Cause order, and *by issue* Causes earlier in the order can settle an Issue type before any lookup. Each finding must cite a **field and value**, or the issue text that matched.
   6. The server confirms every cited value is present in the fetched response. A finding that can't be confirmed is shown as *Unconfirmed* and offers no resolution.
4. **Show** a diagnosis card:
   - Issue type, with why it was chosen.
   - Each Cause checked: applies / doesn't apply / couldn't check, with its evidence value.
   - Each Cause's outcome, styled by its kind. Placeholders in the resolution (`[expiryDate]`) are filled **only from confirmed values** and shown labelled "filled from data". The stored text is never changed.
   - Unverifiable Causes are shown as "probable cause, not checked".
   - Step-by-step progress (Classifying… Looking up vehicle… Checking registration…).
5. **No result:** the card lists every No-result reason that applies, each with a one-line reason, plus the closest unplaced Source resolutions and the Add form.

## Guardrails

- Only the local model on `127.0.0.1` is used.
- Fetched data and Diagnoses are never stored or logged.
- The customer receives only what the agent sends.
- Stored resolutions are never edited by a model. The only change at display time is filling placeholders from confirmed values.
- AD Police vehicle data becomes a model data source. ADR 0002 must be amended, the data minimized in `rule-data.ts`, and the case covered in `tests/llm-boundary.test.mjs`.

## Evaluation

- A fixed test set of 30–50 real issues with a known correct resolution, collected by the owner. The report shows how often the correct resolution is #1 and how often it is in the top 4.
- In use, record only **which answer rank the agent used** (1–4 or none), never issue text.

## Existing Rules

Today's Rules are already Issue types with ordered Causes. They are **migrated into v2 as approved Issue types**, so v2 replaces Rules rather than running beside them.

Branch `rule-checks-by-code` (ADR 0005, issues #5–#9) instead moves Rules to code-checked steps, and #9 plans to stop sending permit data to any model. Because v2 replaces Rules and keeps a model data path, #10 must settle which direction wins before building. New ADRs here are numbered after 0005.

## Open

- **Issue types and Causes:** these come from the owner's resolution text, which hasn't been delivered yet.
- **Text format** of the resolution export: settle it from a 3–5 entry sample.
- **Does `getPODDetails` return contact details and address?** If it doesn't, the cases "select a valid location" and "contact details incorrect" stay *unverifiable*.
- **Plate codes:** the mapping from AD Police plate source, kind and colour codes (as written in pasted API URLs) to names.

## Resolution entry format

The owner delivers resolutions one block per entry. Raw text is still accepted, but distillation then has to guess these fields and an agent fixes them at approval.

```
Issue type: Replace vehicle on parking permit
When: the customer has used all 3 vehicle replacements this year
Check: permit editCount = 3
Outcome: Internal action (assign to Zayed Authority customer service)
Explanation: The customer has used the maximum of 3 vehicle replacement requests allowed in a year, so they can't apply again until [approvalEndDate].
```

Before import, each entry is cleaned as follows:
- Specific values (dates, reference numbers, counts) become placeholders.
- No personal identifiers remain.
- Each entry is a full sentence.
- Duplicates are merged.
- Dates are written as `5 June 2027`.

## Data sources

| Source | Used for | Status |
|---|---|---|
| Permits by Emirates ID (landing page) | No permit linked, active permit, open/rejected request, `editCount`, `approvalEndDate` | Available |
| Permit request details | Status, `isEditable`, `isRenewable`, serviceId | Available |
| PoD card details | Card exists or expired, card reference, disability type | Available. Contact details, address and date of birth: **to confirm** |
| AD Police vehicle by plate | No vehicle, registration expiry, linked permit, traffic number (**to confirm**) | Available |
| PoD card application history and status | Rejected more than 4 times / re-apply date, application already submitted | **Missing**: Causes are *unverifiable* until it exists |
| Vehicles by owner Emirates ID | No vehicle registered to the senior Emirati | **Missing**: *unverifiable* |
| Permit status "awaiting payment" / payment link sent | Permit already renewed, payment link sent | **To confirm** that the status field shows it (#26) |
| Appointments | Appointment already booked | **Out of scope for now** |
| Attachments | Attached permit not from Zayed Authority | Never sent to the AI: *unverifiable* unless the issue text says so |

**Wrong plate category:** when the plate lookup finds nothing, the AI may retry with the 3–4 most common other plate kind codes, within the 8-call cap. A hit means the cause is *Wrong plate category*; no hit means *No vehicle at AD Police*.

## Cases checked against existing data (2026-12-10)

The 5 local Resolved issues and 6 Rules map onto this spec as follows:
- Dubai plate not allowed → *by issue*, Fault.
- "Select a valid location" → *unverifiable*.
- "Can't connect to AD Police" → *by data*, No vehicle. The customer's guess at the cause is ignored.
- Contact details incorrect → *by data* if PoD details include contact fields; otherwise *unverifiable*.
- Replace permit → ordered; more than one permit → Ask the customer.
- Renew permit → ordered; serviceId 7 comes first.
- PoD card exists and is valid → shared Causes.
- Renew PoD card → includes Eligible, proceed.
- Issue permit with an ineligible disability type → Internal action.
- Vehicle not found → conflicting resolutions, combined at approval.

15 sample resolutions from the owner (2026-12-10):
- 9 are checkable with today's APIs: no permit linked (×3, one resolution per Issue type), replacement limit (×2, merged), rejected application, active permit, PoD card already exists.
- 3 are partly checkable: wrong plate category (by retry), wrong traffic number (if AD Police returns it), Senior Emirati service (by issue).
- 3 are unverifiable: rejected PoD card requests, PoD application already submitted, no vehicle registered to the owner.
- 1 depends on an attachment: permit not from Zayed Authority (unverifiable).

8 more samples (2026-12-10):
- 4 duplicate earlier ones: no permit linked, active permit, PoD application submitted, and a merge.
- Checkable: not eligible to renew (`isRenewable`, `expiryDate`); special medical permit can't be renewed (serviceId 7); no PoD card before applying for a permit.
- To confirm: permit already renewed and payment link sent (#26).
- Out of scope: appointment already booked.

Lessons for the entry format:
- Write dates unambiguously (`7 October 2026`); `07/10/2026` can be read two ways.
- The explanation must state the actual answer, not just "guide them how to…".
- Separate entries with a blank line or `---`.

## Later (not phase 1)

- Deterministic Cause checks: a catalogue of check kinds (record not found, date before today, field equals value), configured per Cause, with the AI as fallback.
