# AI Customer Service Portal

Phase 1 is a local support demo for People of Determination (POD). Customer chat finds practice guidance from demo knowledge rules. Agent workspace shows synthetic profiles, rule editing, signed verification receipts, and local human review.

**All demo records, profiles, cases, rules, and guidance are fictional and non-official.** Use fictional details throughout the portal. Keep real names, IDs, case details, and eligibility claims out of all inputs.

## Run locally

Use npm and a supported Node.js version with built-in SQLite and FTS5. The [package engine range](package.json) accepts Node 22 from 22.22.2, Node 24 from 24.15.0, and Node 26 or newer.

```sh
npm ci
npm run dev
```

Open the loopback URL Vite prints. The app opens in **Customer chat**. Select **Agent workspace** in the top navigation or open `#workspace` directly. Use **Mock demo** to walk through the full flow without a model server, account, or API key.

Vite's development server supplies the app and the local API. To preview a build, run `npm run build` and then `npm run preview`. The preview server also supplies the API. Keep the server bound to loopback. The static files in `dist/` require the local API for chat, rules, and review.

## Walk through Phase 1

1. Open **Agent workspace** to see the four built-in profiles (`DEMO-POD-01` through `DEMO-POD-04`) and their fictional support needs and assistive equipment. The **Demo knowledge rules** editor starts with three practice rules in a fresh database. You can create a rule, edit its title, scenario, guidance, or required profile fact, or deactivate it. Inactive rules remain visible in the workspace. Pick **Workspace only** to keep a rule from supplying chat guidance.
2. In **Customer chat**, leave **Mock demo** selected. Try the questions below against the original active rules. Selecting a sample question fills the input. Press **Send** to submit it.

   | Sample question | Demo profile | Expected outcome |
   | --- | --- | --- |
   | Can I get an accessible copy of a document? | `DEMO-POD-01` | `MATCHED`. SQLite supplies practice guidance for a sample HTML copy. |
   | Can I get an accessible copy of a document? | No profile selected | `MISSING_USER_DATA`. Chat asks for the screen-reader-friendly documents fact. |
   | Can I get an accessible copy of a document? | `DEMO-POD-02` | `UNKNOWN_ESCALATE`. The selected profile lacks the rule's required fact. |
   | How do I check my application status? | No profile selected | `UNKNOWN_ESCALATE`. The seed rules have no application-status match. |

3. For a masking example, send `Can I get an accessible copy of a document? Sample ID 784-0000-0000000-0` with `DEMO-POD-01`. The invalid fixture remains visible in your local message. The receipt reports that Emirates ID masking was applied for search and provider input.
4. Open **Agent workspace** and select a chat turn under **Verification receipts**. Inspect the outcome, rule and SQLite source when available, profile facts checked, any missing-data or escalation reason, and the guidance, masking, and provider decisions.
5. Under **Human override or escalation**, select a disposition and enter a fictional review note. For example, escalate the application-status turn with “Check the conflicting statuses in the sample case.” The decision appears in **Human reviews and escalations** alongside the original outcome. An override records a human decision alongside the receipt. The original transcript still shows the automated response.
6. On the same or another receipt, use **Approve a correction example**. For a positive example, describe the fictional accessible-copy turn and enter “Offer the sample HTML copy when the profile confirms a screen-reader document need.” For a negative example, describe a fictional guess about application status and enter “Escalate to a demo agent when no active rule matches.” Each receipt accepts one human review and one correction example. **Correction memory** is for human reference. Chat retrieval and provider input use the demo rules and current submission, respectively.

SQLite FTS5 retrieves active candidates from the masked message by title or seeded alternate phrase. The server checks for a complete normalized title or alternate phrase and reads the required fact from the built-in profile selected by ID. One compatible rule with a known, present fact produces a match. A single rule with an unknown required fact asks for more data. No match, conflicting facts, multiple applicable rules, and a single workspace-only rule all escalate. For an edited or new rule, use its current title in the demo question. Editing a seed rule's title or scenario clears its original alternate phrases.

## AI provider setup

Choose a provider in **Customer chat** before pressing **Send**. The selected adapter runs once, only after explicit submission and only for a `MATCHED` turn. Page load, picker changes, and selecting sample questions make zero provider calls. Turns that need profile data or escalation skip providers.

| Provider | Prerequisites |
| --- | --- |
| **Mock demo** | The default choice. Built-in deterministic formatting needs no external service. |
| **Local AI (llama.cpp)** | Run `llama-server -m /path/to/model.gguf --host 127.0.0.1 --port 8080 --alias local` with a chat-capable GGUF model. The portal calls `/v1/chat/completions`. Set `PORTAL_LOCAL_PORT` or `PORTAL_LOCAL_MODEL` in the portal process environment to match a different port or alias. [llama.cpp server reference](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md) |
| **Ollama** | Run Ollama on `127.0.0.1:11434` with `OLLAMA_NO_CLOUD=1` in its server environment. The portal requests the installed local `qwen2.5:0.5b` model by default. Set `PORTAL_OLLAMA_MODEL` to select a different installed local model and `PORTAL_OLLAMA_PORT` if the port differs. [Ollama local configuration](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features) |
| **Claude (subscription CLI)** | Use a CLI already signed in with a Claude subscription. For a new sign-in, run `claude auth login`. If you set `CLAUDE_CONFIG_DIR`, use the same directory for sign-in and the portal. [Claude Code CLI reference](https://code.claude.com/docs/en/cli-reference) |
| **Codex (subscription CLI)** | The portal uses your stored ChatGPT login from `~/.codex` by default. If you use a custom credential directory, set `PORTAL_CODEX_HOME` in the portal process environment to that directory. For a new sign-in to the default home, run `codex login`. [Codex CLI reference](https://developers.openai.com/codex/cli/reference) |

The server finds `claude` and `codex` on its `PATH`. If the IDE launches the server with a different `PATH`, set `PORTAL_CLAUDE_BIN` or `PORTAL_CODEX_BIN` to the absolute executable path in the server process environment.

To use a dedicated Codex home, set `PORTAL_CODEX_HOME` for the portal and `CODEX_HOME` for sign-in to the same directory.

```sh
mkdir -p "$HOME/.ai-customer-service-portal/codex"
CODEX_HOME="$HOME/.ai-customer-service-portal/codex" codex login
```

Each adapter receives only the current masked message and fixed formatting instructions. Profile facts, session IDs, rule details, and transcript history stay in the portal. The llama.cpp and Ollama adapters use fixed loopback addresses and follow zero redirects. Claude and Codex check stored subscription sign-in before sending the masked message via their CLI in an ephemeral invocation. The portal displays fixed failure messages and discards raw provider diagnostics.

The adapter can choose one of two fixed introductions. SQLite determines the outcome and supplies the practice guidance. There is no provider fallback. If the chosen provider fails, times out, or returns unexpected output, the portal shows the original SQLite guidance with an unavailable status. It makes no further provider call.

## Privacy, receipts, and local data

- **Mask coverage.** The server recognizes ASCII digits in `784-YYYY-NNNNNNN-C` and the compact 15-digit form `784YYYYNNNNNNNC`, provided there is no Unicode decimal digit immediately before or after the value. This is a shape check. Other separators, non-ASCII digits, and other personal information fall outside coverage. Calendar validity and checksums are unchecked. Both `784-0000-0000000-0` and `784000000000000` are deliberately invalid fixtures.
- **Mask lifetime.** The server replaces recognized values with opaque tokens before FTS5 and provider processing. Tokens are stable for the same spelling within a page session on one server instance. Compact and hyphenated spellings produce different tokens. The server masks the reply and can restore only tokens from that submission for local display. The raw lookup lives in memory for that request. Chat responses use `Cache-Control: no-store`.
- **Receipt integrity.** The server signs each receipt with an HMAC bound to the page session and verifies it before saving a review or correction. The secret is generated at server startup. Reloading clears the in-memory transcript and receipts, and restarting the server invalidates existing receipt proofs. Submit a new sample question for a current receipt. These signatures protect the local review flow and carry no official status.
- **Persistence.** Dev and preview share `.local-data/demo-rules.sqlite` for demo rules and `.local-data/demo-verification.sqlite` for human reviews and correction examples. The latter uses separate tables and stores receipt references, the original outcome and rule ID when available, timestamps, and the fictional details you enter. Raw chat turns, complete receipts, selected profiles and facts, and provider text stay out of SQLite. The API rejects recognized Emirates ID shapes in rule text, review notes, and correction examples.

## Known gaps

- Search uses rule titles and seeded phrases, a small set of built-in profiles, and a fixed set of profile facts. Coverage for paraphrases and new scenarios depends on the current demo rules.
- The masking filter has the limited coverage described above. Keep the demo on loopback and use synthetic data only. Production identity checks, staff accounts, and role-based access remain outside Phase 1.
- Escalations are local review entries. Ticket creation and notifications are outside Phase 1. Correction examples are available for human review only.
- **Phase 2 browser automation** and **Phase 3 voice** are deferred.

## Project commands and entry points

| Command | Purpose |
| --- | --- |
| `npm run typecheck` | Check TypeScript types |
| `npm test` | Run the TypeScript and DOM tests |
| `npm run build` | Typecheck and build assets to `dist/` |
| `npm run preview` | Serve the build with the local API |

The browser entry point in `src/main.ts` calls `/api/chat`, `/api/demo-rules`, and `/api/demo-verification`. `vite.config.mjs` installs those routes in dev and preview. `src/server/demo-rule-store.mjs` manages SQLite and FTS5, and `src/server/triage.ts` coordinates masking, deterministic triage, and provider formatting.
