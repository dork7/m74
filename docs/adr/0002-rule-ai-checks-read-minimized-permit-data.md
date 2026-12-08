# Rule AI checks may read permit data, on the local model only

## Context and Problem Statement

Permit-service (TAMM/ZHO) responses went only to the signed-in agent and were never sent to a model. Agents asked for Rules that pass the customer's fetched parking permit and PoD card data to the AI, so the AI can decide whether a rule applies and write a response for that customer.

## Decision Outcome

A rule description determines whether it reads parking permit or PoD card data. When the finder has that data, the browser sends it with the rule ID to `/api/rules` (`check`), without attachments. The server then does three things:

1. It removes attachment fields with `src/server/rule-data.ts`. Other fields, including Emirates IDs, names, contact details, card and plate numbers, application IDs and dates, remain. If the full remaining data exceeds the model input limit, the check fails rather than truncating it.
2. It sends the data, issue and rule description as written to the local summary model on 127.0.0.1.
3. It returns the verdict and response.

Nothing from the check is stored or logged. Every other model path still receives no permit data.

## Consequences

Emirates IDs, names, contact details, card and plate numbers, dates of birth, disability details and other non-attachment fields can reach the local model when a rule reads that data. They never leave the machine. `tests/llm-boundary.test.mjs` and `tests/rule-data.test.ts` verify that attachment fields are withheld while those other fields are kept.
