# Rule AI checks may read minimized permit data, on the local model only

## Context and Problem Statement

Permit-service (TAMM/ZHO) responses went only to the signed-in agent and were never sent to a model. Agents asked for Rules that pass the customer's fetched parking permit and PoD card data to the AI, so the AI can decide whether a rule applies and write a response for that customer.

## Decision Outcome

A rule can opt in to an **AI check** and name which data it reads (Parking permit and/or PoD card). When the finder has that data, the browser sends it with the rule ID to `/api/rules` (`check`), without attachments. The server then does three things:

1. It minimizes the data with `src/server/rule-data.ts`. Names, Emirates IDs, phone numbers, emails, PoD card numbers, plate, chassis and traffic numbers, and attachments are withheld. Any identifier left in the remaining text is masked.
2. It sends the data, with the masked issue and the rule, to the local summary model on 127.0.0.1.
3. It returns the verdict and response.

Nothing from the check is stored or logged. Every other model path still receives no permit data.

## Consequences

Quasi-identifiers such as date of birth, gender, nationality ID and disability type can reach the local model when a rule reads that data. They never leave the machine. `tests/llm-boundary.test.mjs` and `tests/rule-data.test.ts` fail if a withheld field reaches the model. Adding a field that identifies a person to the permit service's responses means adding it to `withheldKey` in `rule-data.ts`.
