# Rules are translated into checks when saved, and code checks them on every issue

Status: accepted (2026-12-10). Supersedes ADR 0002 once every saved Rule is confirmed in the new form.

## Context and Problem Statement

Under ADR 0002, every Rule's prose, the masked issue and the customer's permit and PoD data went to the local model on each search. The model decided whether the rule applied and wrote the reply. Every saved rule turned out to be an ordered decision list over permit or PoD fields: a record found or not found, an expiry date before today, `isEditable`, `isRequestOpen`, `editCount`, `serviceId`, `isRenewable`, `DisabilityTypeId`. Each rule quoted or described a fixed reply. The model still got those comparisons wrong, so the code accumulated a prompt patch about expiry dates and four repair functions that re-ask the model or overwrite its reply. Rule descriptions had started instructing the model in capitals ("ALWAYS answer applies=yes"). Results changed between runs and needed Ollama.

## Decision Outcome

Agents keep writing rules in plain English. The model reads a rule **once, when it is saved**, and code checks it on every issue.

1. **Translate at save.** The local model receives the rule text (masked with `issue-text.ts`) and the catalogue of known permit and PoD fields: names, plain labels and types, never customer data. It returns ordered steps. Each step has conditions and a reply. The agent sees the steps as "When … → Reply …" lines and confirms them before the rule is saved. The rule's English text stays the source of truth. Editing means changing the English, translating again and confirming again.
2. **Fixed comparisons only.** A condition is one of: equals or not equals, one of, number at least or at most, record found or not found, and number of permits. Date and time conditions are blocked for now (decided 2026-12-22): five rounds of checking each found a new date wording that was translated into the wrong days, such as two overlapping "within N days" windows swapped. The block has three layers, so no single word list decides it: code lists every sentence with a date or time word, number with a time unit or numeric date, in English or Arabic, before the model is called (`src/server/date-sentences.ts`); a step on a time field (a date, or a field about expiry, start, end, issue or validity) is refused when translated, saved or run; and whatever the model labels as a time condition or lists as unsupported stays listed, because code may only add to the model's list. The rule language keeps "date before today" and "on or after today" only so older saved rules can still be read. A sentence that maps to none of them blocks saving and is highlighted for the agent to reword. The translating model alone can't be trusted to report such a sentence: it tends to pick the nearest field or drop the condition. So a separate model call labels each sentence's conditions with the check that can test them, or none, and code compares those labels with the steps (`src/server/rule-conditions.ts`). While any sentence is listed, no steps are shown, because the model may have invented them for that sentence. The list holds only the rule's own sentences, never the model's comments.
3. **Replies are the agent's words.** Code takes each quoted reply from the rule's own text (`src/server/rule-quotes.ts`). Long quotes are hidden from the translating model and put back afterwards, because it can lose sentences when copying them. The save is refused if a quoted reply isn't exactly a whole quoted passage of the rule, or if the rule's quotation marks don't pair up. A described reply gets a template drafted by the model once, style-checked and confirmed by the agent. Placeholders such as `{pod.expiryDate}` are filled from the data, with dates written "15 April 2025".
4. **Code checks every issue.** Each rule has a topic (for example *Parking permit · Renew*). The issue's topic comes from the existing intent and subject patterns, shown as a chip the agent can change. In the browser, each confirmed rule for that topic runs its steps in order on the data already fetched, and the first matching step gives the reply. A customer with several permits gets one result per application ID. "Today" is the date in UAE time.
5. **No silent guesses.** When a step needs data that is missing, malformed, or from a lookup that failed, checking stops with a fixed message. The message names the rule, the step, the record and the reason, and suggests what to do next. "PoD card not found" is a condition a rule can check, not an error.

Permit and PoD data no longer reach any model. Rule checks need no model, so they work when Ollama is down. Only adding or editing a rule needs it.

## Migration

Saved rules without steps show **Needs confirming** and keep using the ADR 0002 check until an agent translates and confirms them. Once none remain, the ADR 0002 path is removed: `checkRule` and its repair functions, `rephraseRuleDescription`, `src/server/rule-data.ts`, and text-similarity matching for rules. `tests/llm-boundary.test.mjs` then fails if any permit or PoD field reaches a model.

## Considered options

- **Keep the model checking on every issue and clean up the prompt.** Rejected: the failures came from the model doing date and flag comparisons that code does exactly. More prompt patches had already stopped converging.
- **A form editor for conditions (field, operator, value).** Rejected: agents would have to know the API's field names. Translation gives the same checks from plain English, and the agent confirms them in plain English.
- **Fall back to the model for sentences that can't be translated.** Rejected: it would bring back every problem above for the rules that need it most.
- **Have the model write a reply for each customer.** Rejected: rules already quote their replies, and customer-facing text stays the agent's (ADR 0003).
