# Rule dates are checked by code and the local model, and the agent is asked when they disagree

Status: accepted (2026-12-25). Refines the date block in ADR 0005, point 2.

## Context and Problem Statement

Date and time conditions in rules are blocked for now (owner rule, 2026-12-22): every sentence with one, in English or Arabic and in any wording, is listed as unsupported with no steps, and Save stays disabled. Ordinary rules must not be blocked. Five rounds of a code-only detector (`src/server/date-sentences.ts`) failed fresh wordings in both directions: the last check found it missed date wordings such as "isn't yet effective", "after Maghrib", "Ashura", لا يزال صالحا, البارحة and عتيقة, and blocked ordinary rules such as "valid for all emirates", "the surname is Rajab", "plate 4/77" and صالحة لجميع الإمارات. A closed word list can't tell these apart.

## Decision Outcome

Owner decision, 2026-12-25: "Code list plus a model check, ask when unsure".

1. **Two signals per sentence.** Code's detector reads the masked title and each description sentence. A separate, focused call to the local model (`judgeRuleDates` in `src/server/ollama-local.mjs`, apart from the translate prompt) answers for each sentence, reply clauses included, whether it depends on a date or time: yes, no or unsure, with a short reason. It gets only the masked sentences, never field names or customer data. `src/server/date-check.ts` combines the two.
2. **Agree: decide. Disagree or unsure: ask.** Both say dated: the sentence is listed as unsupported, the rule isn't translated, and Save stays disabled, as before. Both say not dated: the rule is translated. They disagree, or the model is unreachable, unsure or answers out of shape: the rule is translated, but the Rules form shows the sentences with why each is asked and the question "Does this rule depend on a date or time?" with Yes and No. No steps are shown and Save stays disabled until it is answered. Yes lists the sentences as unsupported; No shows the steps and allows the save. Nothing is ever allowed silently when unsure.
3. **The answer is stored.** Save sends the answer. The server uses the check the agent saw when translating (or runs it again) and refuses a rule both signals find a date in, an asked rule without an answer, and an answer of Yes. The rule is stored with `date_check` = `not-dated` or `answered-no`.
4. **The second gate stays.** A step on a time field, or one that compares a date-like value, is refused at save and never run, whatever the date check said.
5. **Rules saved before this change.** A rule with steps and no recorded date check (`date_check` null) is never run in the finder and shows **Needs confirming**. A list or search starts a re-check of such rules in the background, with the same check, a few at a time. Both signals clear: `not-dated`, and the rule is used again. Anything else: `unconfirmed`, and it stays unused until an agent edits, translates and answers the question. When the model can't be reached, nothing is recorded and the re-check waits five minutes before trying again.

## Consequences

- Translating a rule makes one more model call, a short one (a few seconds on qwen2.5:14b). Saving reuses the translation's check while the server runs, so it usually makes none.
- With Ollama down, every sentence is asked about, so an agent can still save an ordinary rule by answering No.
- A rule both signals get wrong (code misses the date and the model says no date) is still allowed. The live check (`tests/rule-date-check-live.test.mjs`) runs every fresh wording against the real model to catch this.

## Considered options

- **A sixth round of the code detector.** Rejected: five rounds each failed fresh wordings both ways.
- **The model alone.** Rejected: it is not deterministic enough to block on its own, and it is sometimes unreachable.
- **Block whenever either signal says dated.** Rejected: it blocks ordinary rules whenever code misreads a name, plate or scope word, which the owner ruled out.
