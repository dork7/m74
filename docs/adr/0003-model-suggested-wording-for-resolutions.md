# A local model may suggest wording for a Resolution, but only an agent's save changes stored text

Customers see Resolutions and Rule messages in the TAMM case notification, and quality review returns any that break TAMM's writing guidelines (`docs/resolution-writing-guidelines.md`). Agents needed help meeting the standard. But the glossary said a Resolution is "never reworded by a model", so the stored text is exactly what an agent wrote and is attributed to them.

We keep that guarantee and allow one narrow exception. When an agent asks, the local summary model may propose **Suggested wording** for the draft they are writing. It is shown next to the draft, labelled with the model name, and is never stored by itself. The agent chooses **Use this**, edits the text if needed, and saves. The save is attributed to that agent, as with any edit. The model never changes a stored Resolution, and the "Suggested resolution" a search returns is still shown word for word.

Most of the help needs no model. A pattern-based style check (`src/resolution-style.ts`) flags breaches as the agent types and offers Fix buttons where only one answer is correct (British spelling, date, time, currency and phone formats, greetings and sign-offs). Warnings never block saving.

## Guardrails

- Only the masked draft reaches the model, and only the local model on `127.0.0.1`. `tests/llm-boundary.test.mjs` covers the call.
- The server refuses a suggestion that contains a fact the draft doesn't have: a reference, link, date, time, amount, number or masking token (`src/server/wording-facts.ts`). Dates, times and amounts are compared after normalising, so "15/04/2025" may become "15 April 2025".
- Identifiers in the suggestion are masked before it is returned.

## Considered options

- **Rewrite automatically on save.** Rejected: customers would see text no agent read, and the attribution would be false.
- **Paste the whole guidelines document into the prompt.** Rejected: `qwen2.5:14b` follows a long style guide poorly. A short prompt with a few worked examples works better, and the deterministic check handles the mechanical rules.
- **Block saving while warnings remain.** Rejected: pattern checks are sometimes wrong (a quoted service name with US spelling, for example), and quality review remains the real gate.

## Consequences

The check is English only. Arabic text gets no warnings rather than false ones, and Arabic rules such as the singular "طلبك" are left to a later change. Model failures return fixed messages, and the check and Fix buttons keep working without Ollama.
