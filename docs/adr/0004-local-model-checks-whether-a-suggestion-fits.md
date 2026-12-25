# The local model checks whether each suggested resolution fits the issue, as advice the agent can see

The finder picks resolutions by similarity: embeddings, key terms, and pattern checks for emirates and subjects. Tickets written in the same template ("The user would like to report a technical issue on the TAMM platform… Parking Permit for People of Determination…") scored as similar even when the problems differed, so a resolution about vehicle plates was suggested for a permit that wouldn't download, and for a failed payment. Each new pattern check caught one more kind of mismatch, but none of them read the problem.

After a search, the browser now asks the server to check each Suggested resolution card in turn (`checkFit`). The local summary model reads the masked pasted issue, the saved (masked) issue and its resolution. It states each problem, then answers fits / doesn't fit / unclear with a one-sentence reason. The card shows the verdict with the model's name. A card that doesn't fit is marked "Set aside by AI check" and moved below the others. When every card is rejected, the result reads "No confident resolution found" and the Add form opens.

## Guardrails

- Only masked text reaches the model, and only the local model on `127.0.0.1`. The reason is masked again before it is returned. `tests/llm-boundary.test.mjs` covers the call.
- The check is advice, shown with its reason: nothing is stored, and the stored resolution is still shown word for word. An agent can still copy or edit a card that was set aside.
- Without Ollama the cards stay as the scores placed them, and each says the AI check is unavailable.

## Considered options

- **More pattern checks only.** Rejected as the whole answer: every new ticket template needs a new word list. They stay as a fast first filter.
- **Check inside the search request.** Rejected: one model call per candidate takes seconds each on `qwen2.5:14b`. The result is shown at once and the checks fill in.
- **Compare the resolution with the customer's description.** Rejected after testing on real tickets: customers often guess the cause wrongly ("can't connect to AD Police" when the plate details were wrong), so the model rejected the right resolution. The prompt compares the two problems, and treats the resolution's cause as what the agent found.
