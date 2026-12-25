# AI Customer Service Portal

Phase 1 is a local support portal for People of Determination (POD). Customer chat finds practice guidance from demo knowledge rules and is open to everyone. Agent workspace requires signing in and has these tabs:

- **Resolution finder** (the default). Paste a support issue to get the stored resolution of the most similar past issue, with references and the reasons it was chosen. If no confident match exists, save the resolution so the next similar issue finds it.
- **Users** (admins only). Add users, reset passwords, disable accounts, and change roles.

**Customer chat and its profiles and rules are fictional and non-official.** Keep real names, IDs, case details, and eligibility claims out of them. The resolution finder is the exception: it may hold real issue text, with personal identifiers masked before anything is stored or searched (see [ADR 0001](docs/adr/0001-real-issue-text-with-identifier-masking.md)).

## Run locally

Use npm and a supported Node.js version with built-in SQLite and FTS5. The [package engine range](package.json) accepts Node 22 from 22.22.2, Node 24 from 24.15.0, and Node 26 or newer.

```sh
npm ci
npm run dev
```

Open the loopback URL Vite prints. The app opens in **Customer chat**. Select **Agent workspace** in the top navigation or open `#workspace` directly. Use **Mock demo** to walk through the full flow without a model server, account, or API key.

Vite's development server supplies the app and the local API. To preview a build, run `npm run build` and then `npm run preview`. The preview server also supplies the API. Keep the server bound to loopback. The static files in `dist/` require the local API for chat, sign-in, and the resolution finder.

## Sign in

Agent workspace and its APIs require a portal account. Customer chat doesn't.

1. On first start, the server creates an **`Admin`** account with the default password **`admin123`**. To use a different initial password, start the server with `PORTAL_ADMIN_PASSWORD` set for the first run.
2. Open **Agent workspace** and sign in as `Admin` / `admin123`. For now the portal doesn't force a change of this default. Use **Change password** in the header (at least 10 characters) before anyone else can reach this machine.
3. Under **Users**, add an account for each support agent. Leave the initial password blank to generate one, then hand it over. Passwords set or reset from **Users** are temporary, so the user must choose a new one at first sign-in.

Lost the Admin password? Run `npm run admin:reset-password` (or `npm run admin:reset-password -- <username>` for another account). It resets the account to `admin123`, re-enables it, and signs it out everywhere. Add `--random` to generate a random temporary password instead, which must be changed at the next sign-in.

How it works:
- Accounts live in `.local-data/portal-users.sqlite`. Passwords are stored as salted `scrypt` hashes.
- The browser holds a random session token in an `HttpOnly`, `SameSite=Strict` cookie. Only its SHA-256 hash is stored.
- Sessions end after 8 idle hours or 24 hours in total, when you sign out, when an admin disables the account or resets its password, and (for your other sessions) when you change your password.
- Five failed sign-ins lock that username for a minute.
- **Roles:** `admin` can manage users, `agent` can use the workspace. Admins can't disable or demote themselves, and the last active admin can't be removed.

Saving, editing, and deactivating a resolution records who did it. The finder shows "Saved by *Name (username)*", and the Resolved issues list also shows who edited or deactivated an entry. Entries saved before sign-in existed show "Saved before sign-in". Disabled accounts keep their attribution.

## Permit service (TAMM / ZHO)

The server wraps the ZHO parking-permit APIs. The browser never sees the credentials or the token.

1. Copy `.env.example` to `.env` (already done in this checkout) and set `TAMM_USERNAME` and `TAMM_PASSWORD`. The server encodes them as base64 `username:password` for the `Authorization: Basic` header. Wrap a value in single quotes if it contains `#`, spaces, or quotes. `TAMM_BASE_URL` defaults to the dev host. `.env` is gitignored, and Vite refuses to serve it.
2. Restart `npm run dev` so the server reads `.env`.
3. Check the connection and see the shape of the responses with `npm run tamm:probe -- <emiratesId>`. It prints field names, types, and permit counts, with Emirates IDs, names, dates, phone numbers, and attachments masked, and never prints credentials or tokens. Add `--no-attachments` to skip attachment content.

`src/server/tamm-client.mjs` gets a token from `getAuthToken` and caches it (refreshing it once if a call is rejected). It then calls `parkingPermitLandingPage` for the Emirates ID (with `isRequestOpen=1`, so open requests are included), `getParkingPermitRequest` for every `zhoApplicationId` found (one or many permits), and `getPODDetails` once for each distinct `beneficiaryEmiratesId`. A failure in one detail call is reported next to that permit or beneficiary instead of failing the lookup. Calls use HTTPS (plain HTTP only on loopback for tests), follow no redirects, time out after 20 seconds (`TAMM_TIMEOUT_MS`), and return fixed error messages without upstream response text.

**In the resolution finder:** when a pasted issue contains an Emirates ID, the issue is searched as usual with the ID masked as `[EMIRATES_ID]`, and the ID is never saved. The browser then asks `POST /api/permits` (`{"action": "lookupIssue", "issue": …}`) to look up every ID in the text, up to three.

An issue can name a permit application ID instead, such as `PSMCD-123456789` (three to six letters such as `PSMCD` or `PPOD`, a hyphen, nine digits). Each one, up to three, goes to `getParkingPermitRequest`, and the `beneficiaryEmiratesId` in that response goes to `getPODDetails`. Application IDs are kept as written, like case numbers, and left out of the search text. An application already returned by an Emirates ID lookup in the same issue isn't fetched twice. An unknown application ID shows **Parking permit · No data found** and **PoD card · No data found**.

The local summary model (`qwen2.5:14b`) also reads the masked issue on every search and lists application IDs written in other ways, such as `ppod 202615587` or `PPOD202615587`. A candidate is used only if it's actually in the text, has 2–8 letters and 6–12 digits, and isn't a case number. It's then looked up as `LETTERS-DIGITS`, and the status line says **found by AI**. When the pattern match finds no ID, the permit section stays hidden unless the AI finds one. If Ollama isn't running, only the pattern match is used. The first check after Ollama starts can take several seconds while the model loads.

**Vehicles (AD Police):** when an issue contains a vehicle's plate combination as fields, the portal asks `ADPolice/vehicle/platecombination` (same credentials and token) for the vehicle's registration. The issue can give the fields as JSON or as `key: value` text: `plateNumber` with `plateColorCode`, `plateSourceCode` and `plateKindCode`, and optionally `trafficNumber`. For example:

```json
{ "trafficNumber": "1000000000", "plateNumber": "12345", "plateColorCode": 1, "plateSourceCode": 1, "plateKindCode": 1 }
```

Each such vehicle gets a **Vehicle · Plate *number*** button that opens the registration (owner, insurance, licence and registration dates, vehicle type, model, colour). It reads **No data found** when AD Police has no vehicle with that combination (`success: false`), and **Unavailable** when the call failed. Up to three vehicles are looked up per issue. The vehicles on each permit's `vehicleDetails` (plate number, colour, source, kind) are looked up the same way, and their registration appears in that permit's side sheet. Plate and traffic numbers written as fields are masked as `[PLATE]` and `[TRAFFIC_NUMBER]` for finder search and storage. Legacy rule AI checks receive minimized data with identifying fields withheld. AD Police registration data goes only to the agent and isn't stored or passed to rule AI checks.

While the lookup runs, a **Permit details · Loading…** button with a spinner sits where the buttons appear, beside the **Agent workspace** heading (only when the issue visibly has an Emirates ID or application ID). Each loading, permit, PoD card, vehicle, empty, and error button expands from the viewport's bottom-right corner into its place in the heading with a genie-like pop; reduced-motion settings skip this entrance. A **Customer permits** status line shows progress and errors. The details open from buttons beside the **Agent workspace** heading:

- **Open request · *application ID***: an in-progress request (`isRequestOpen` is `"true"`), which has no permit number yet.
- **Parking permit · *application ID***: one per permit, labelled with its `zhoApplicationId`, with the beneficiary's Emirates ID underneath. The reference number remains in the permit details.
- **Parking permits · No data found**: when the person has no permits (an empty list, `success: false`, or 404). Its sheet shows the service's `descEn` explanation when one is sent.
- **PoD card · *card number***: always shown, with the card holder's Emirates ID underneath. There's one per beneficiary, or one for the pasted Emirates ID when there are no permits. It reads **No data found** when the service has no card, and **Unavailable** if the call failed.
- **Parking permits · Unavailable**: when the lookup itself failed. Its sheet shows the reason.

A permit button opens a side sheet with:

- status badges;
- the landing-page **Summary**;
- the `getParkingPermitRequest` **Request details**;
- the beneficiary's `getPODDetails`.

The sheet closes with ✕, Esc, or a click outside it, and a new search clears the buttons. Every non-empty field is shown with a readable label. Nested objects and lists become collapsible sections, attachments become download buttons decoded in the browser, and a failed call shows a message in its section.

Lookups are for signed-in users only. Results go to that user and aren't stored or logged. They reach a model only through a legacy rule's AI check on the local model, after identifying and attachment fields are removed (see Rules). `{"action": "lookup", "emiratesId": "784…"}` looks up a single ID directly.

## End-to-end tests

`npm run test:e2e` drives the portal in Chromium with [Playwright](https://playwright.dev) against the real local models, so Ollama must be running on `127.0.0.1` with `bge-m3` and `qwen2.5:14b` pulled (or the models named by `PORTAL_EMBED_MODEL` / `PORTAL_SUMMARY_MODEL`). The run stops early with the `ollama pull` command to use if one is missing.

```sh
npx playwright install chromium   # once
npm run test:e2e                  # or npm run test:e2e:ui to watch and step through
```

Each run starts its own Vite server on port 5199 with a fresh temporary `PORTAL_DATA_DIR` (deleted afterwards), so your `.local-data` is never touched. Specs live in `e2e/*.e2e.ts` and run one at a time, since they share that data and the local model handles one request at a time. The first model call can take a minute while `qwen2.5:14b` loads. Failures keep a trace and screenshot in `test-results/`; open the report with `npx playwright show-report`. Keep Emirates IDs and application IDs out of e2e issue text: `.env` is still loaded, so they would reach the TAMM dev service. `npm test` (Vitest) doesn't run these specs.

## Try Customer chat

Customer chat answers from three built-in demo rules in `.local-data/demo-rules.sqlite`, using four built-in synthetic profiles (`DEMO-POD-01` through `DEMO-POD-04`). There's no screen for editing rules or reviewing chat turns.

Leave **Mock demo** selected and try these questions. Selecting a sample question fills the input. Press **Send** to submit it.

| Sample question | Demo profile | Expected outcome |
| --- | --- | --- |
| Can I get an accessible copy of a document? | `DEMO-POD-01` | `MATCHED`. SQLite supplies practice guidance for a sample HTML copy. |
| Can I get an accessible copy of a document? | No profile selected | `MISSING_USER_DATA`. Chat asks for the screen-reader-friendly documents fact. |
| Can I get an accessible copy of a document? | `DEMO-POD-02` | `UNKNOWN_ESCALATE`. The selected profile lacks the rule's required fact. |
| How do I check my application status? | No profile selected | `UNKNOWN_ESCALATE`. The demo rules have no application-status match. |

For a masking example, send `Can I get an accessible copy of a document? Sample ID 784-0000-0000000-0` with `DEMO-POD-01`. The invalid fixture remains visible in your local message, but search and providers see a masked token.

SQLite FTS5 retrieves active candidates from the masked message by title or seeded alternate phrase. The server checks for a complete normalized title or alternate phrase and reads the required fact from the built-in profile selected by ID. One compatible rule with a known, present fact produces a match. A single rule with an unknown required fact asks for more data. No match, conflicting facts, and multiple applicable rules all recommend escalation.

## Resolution finder

The finder runs entirely on this machine. It uses Ollama on `127.0.0.1` for embeddings and an optional summary, and SQLite for storage. Issue text is never sent to a hosted provider.

### Setup

```sh
ollama pull bge-m3        # embeddings (about 1.2 GB), handles English and Arabic
ollama pull qwen2.5:14b   # optional: "Explain with local AI" summaries and "Suggest wording"
```

Set `PORTAL_EMBED_MODEL` or `PORTAL_SUMMARY_MODEL` to use other installed models, and `PORTAL_OLLAMA_PORT` if Ollama doesn't listen on 11434. Without Ollama, the finder still works but compares key terms only. Its result panel says so, and reworded or Arabic issues may be missed. Entries saved while Ollama is down are embedded on the next lookup with Ollama available, as are all entries after `PORTAL_EMBED_MODEL` changes.

### Use

1. Open **Agent workspace**. **Resolution finder** is selected.
2. Paste the issue, for example a ticket that starts "Incident created from Case: CD0878112 …". Optionally choose a **Service**. It's filled in automatically when the issue names a service such as "using the … service".
3. Press **Find resolution**. The result is one of:
   - **Suggested resolution.** The stored text of the best match, word for word, in its own card with **Copy** and **Edit this resolution**. Every other past issue that also clears the threshold (and isn't set aside) follows in its own card, marked **Also matches**, with **Copy** and **Edit**. **Why this resolution** is collapsed below the cards; open it for the score against the threshold, embedding similarity, key terms shared with the pasted issue, whether the service matches, and how the next candidate scored. Up to three references show each past issue, its source case and incident numbers, and its evidence. Use **Edit this resolution** to correct the stored text, or **Add a different resolution** when the suggestion belongs to a different problem.
   - **Several close matches.** When two past issues score within 0.15 of each other (`conflictMargin`) and give different resolutions, both are shown as **Suggested resolution** cards, best first, each with **Copy** and **Edit**. **Why this resolution** notes that they differ, so you choose the one that fits.
   - **No confident resolution found.** The closest past issues are listed as near misses, and the **Add a resolution** form opens. It saves the resolution with the issue you searched. Its **Source case** and **Incident number** fields are filled in from the issue when it names them (a case number such as `CD0878112`, an incident number such as `INC33234`: "INC" and 4–12 digits). Edit them, or type them if the issue doesn't name them.
   **Emirates:** a past issue that names an emirate (Dubai, Abu Dhabi, … in English or Arabic, links ignored) is never suggested for an issue that names only other emirates. It's listed as **Set aside**, and the result says why, for example "RES-0001 scored 0.71, above the threshold of 0.45, but was set aside: it names Dubai, and the pasted issue names only Abu Dhabi." When the pasted issue names no emirate, the suggestion stands and **Why this resolution** asks you to check which emirate applies.

   **Subjects:** the same applies to what an issue is about: vehicle details, contact details (email, phone), the address, payment, downloading the permit, or documents, by the words it uses (`findSubjects` in `src/server/issue-text.ts`; add words there as agents report misses). A past issue about a subject is suggested only when the pasted issue mentions that subject too: one about vehicle details isn't suggested for an issue about contact details, or for one that never mentions a vehicle, however alike the ticket wording reads otherwise. Both checks show as **Emirate** and **Subject** on each reference.

   **Vehicle check:** when the issue contains a plate combination, the AD Police result appears at the top of the finder result. **Vehicle not found at AD Police** means AD Police answered (so the connection works) but has no vehicle with those details, so the details the customer entered are most likely wrong. A **Suggested reply** card (with no identifiers) then comes first in the result: **Copy** puts it on the clipboard, and **Save this resolution** saves it straight away as the resolution for the searched issue, with the service, case and incident numbers the search found. **AD Police lookup failed** means the portal couldn't reach AD Police either, so a connection problem may be real. **Vehicle found at AD Police** means the plate details are valid.
   **AI check** (ADR 0004): after the result appears, the local model checks each Suggested resolution card in turn and writes its verdict on the card: **Fits**, **Doesn't fit** or **Unclear**, with a one-sentence reason. It compares the problem in the pasted issue with the problem the saved case was about, ignoring shared ticket wording. A card that doesn't fit is marked **Set aside by AI check** and moved below the others. If none fit, the result changes to **No confident resolution found** and the Add form opens. Only masked text goes to the local model. Without Ollama, each card says the AI check is unavailable and the scores decide as before.
4. Optionally press **Explain with local AI** for a one-paragraph summary. It is labelled as AI-written, it sees only the references shown, and it never replaces the stored resolution.

### Writing help

The resolution forms (**Add a resolution** and the inline **Edit** form) check the text against TAMM's writing guidelines (`docs/resolution-writing-guidelines.md`, ADR 0003) as you type. The Rules form shows the same style warnings under AI-drafted replies when you translate a rule.

- **Warnings** list greetings and sign-offs, formal phrases ("Kindly", "Please be informed"), US spellings, dates, times, amounts and phone numbers in the wrong format, ALL CAPS, lowercase sentence starts, passive or third-person wording ("The customer was informed"), and redirects to phone or email. Arabic text isn't checked. Warnings never stop you saving.
- **Fix** appears where there is exactly one right answer: `license` → `licence`, `15/04/2025` → `15 April 2025`, `14:30` → `2:30 PM`, `AED35k` → `AED 35,000`, `0501234567` → `+971 50 1234 567`, and removing a greeting or sign-off.
- **Suggest wording** sends the masked draft to the local summary model (`qwen2.5:14b`), which rewrites it to the guidelines. The suggestion appears below with any warnings it still has. **Use this** puts it in the field, and you still review it and press Save. A suggestion that adds a reference, date, amount, link or other detail your draft doesn't have is refused. Without Ollama, the warnings and Fix buttons still work.

Saved entries appear under **Resolved issues**, where you can **Edit** a resolution or **Deactivate** an entry, which removes it from search. An edit replaces the resolution shown in future lookups, records the previous text and time in the `resolution_edits` table, shows an "Edited" date, and re-embeds the new text. The issue text itself can't be edited, so a different problem needs a new entry.

### How matching works

The finder strips personal identifiers, ticket boilerplate ("Dear Team", "Incident created from Case:", "Kindly investigate …"), and case numbers from the pasted text before searching. The boilerplate list is `boilerplatePhrases` in `src/server/issue-text.ts`. The score combines:

- **Meaning (80%).** Cosine similarity of `bge-m3` embeddings, rescaled so that unrelated issues (about 0.54) score near 0 and reworded duplicates (0.70 and up) score high.
- **Key terms (20%).** The share of the pasted issue's rarer words that also appear in the past issue.
- **Service bonus (+0.05)** when both name the same service.

Meaning is compared with both the saved issue and its resolution text, and the closer one counts. Similarity to a resolution is discounted by 0.05, because resolutions are more generic. This catches a customer who describes the problem in the resolution's words: "incorrect address" matches a saved "select a valid location" issue whose resolution talks about address details. The evidence says "(resolution text)" when that's where the match came from.

Key terms are counted from the resolution text as well as the issue. A short search of up to 3 specific key terms, such as "address issue", is scored on those terms and on meaning in equal parts. Words that appear in nearly every issue for these services (card, permit, application, parking, service, POD and similar; `genericTerms` in `src/server/issue-text.ts`) don't count as specific, so "card issue" alone doesn't match. In a search of 1–2 specific terms, terms that no saved entry contains are ignored.

Before comparing, both sides spell shared names the same way: "POD", "PoD" and "People of Determination" are all searched as "People of Determination (POD)". Stored and displayed text is unchanged. The list is `searchSynonyms` in `src/server/issue-text.ts`. When it changes, bump `searchTermsVersion` in `src/server/text-scoring.ts`, and saved entries are re-embedded on the next search.

A result counts as confident at 0.45 or more (0.50 in key-terms-only mode). Two confident matches with different resolutions (embedding similarity below 0.9) are reported as conflicting. These values are in `scoring` in `src/server/text-scoring.ts`, shared with rules. They are provisional, calibrated on a handful of pairs, so retune them once a real sample set is loaded.

### Rules

The **Rules** tab holds guidance any signed-in agent can add, edit, or deactivate. Write a title and describe when the rule applies and what to reply in plain English. Put any wording you want to keep exactly in its own pair of quotation marks. Code copies quoted replies from the rule itself, so the model's copy is never used, and **Save rule** refuses a quoted reply that differs from the rule. A quote is never replaced by a drafted reply: a quote after a reply verb (say, reply, tell; قل، رد، أجب، اكتب، أرسل، أخبر، أبلغ), or one that ends its clause, has to be a step's reply word for word, or its sentence is listed. Select **Translate into checks**, review the **When → Reply** steps, and confirm **What this rule handles** before saving. Translation makes three or four calls to the local model, about 10–30 seconds in all: one checks each sentence for a date or time, one lists each sentence's conditions, one writes the steps, and a fourth repeats the steps if they don't match those conditions. Sentences with a condition that permit and PoD data can't answer (a customer's mood, a number plate, "within 3 months"), or that the steps still don't match, are listed and keep **Save rule** disabled. **Date and time conditions aren't supported for now.** Each sentence, and the title, is checked two ways: by code, which reads the rule's own words (expiry or validity, a change in validity such as "ceased to be valid", "no longer active" or لم تعد صالحة, a start or end, days, weeks, months, "48h", "5/3", month names, holidays, times of day, and the same in Arabic), and by a separate short call to the local AI, which says whether the sentence depends on a date or time and why. When both find a date, the sentence is listed and **Save rule** stays disabled, whatever the translation returns. When both find none, the rule translates as usual. When they disagree, or the local AI can't be reached or isn't sure, the form names the sentences with why each is asked and asks **Does this rule depend on a date or time?** No steps are shown and **Save rule** stays disabled until you answer: **Yes** lists the sentences for rewording, **No** shows the steps and lets you save. **Change answer** asks again. The answer is saved with the rule. Code reads only a sentence's condition: words inside a quoted reply are not read. Words are matched whole, and a number counts only in a date or time shape, so a fee of ١٥٠٫٥٠ or a service ID of 2020 is not a date. See [ADR 0006](docs/adr/0006-rule-dates-checked-by-code-and-the-local-model-and-asked-when-unsure.md). An "Otherwise" sentence in a rule with a date is listed too. Plain numbers, such as "edited more than 4 times", still translate. A condition the translation labels with a time field is listed, and a sentence it lists stays listed. **Save rule** also refuses any step on a time field (a date, or a field about expiry, start, end, issue or validity), and the rule test and the finder never run one: a saved rule with a date step shows "Rules with a date or time condition aren't checked for now", and the rules library marks it. Rules saved with steps before the date check aren't run until a background re-check with the same check clears them; until then, or if the check finds a date or is unsure, the library shows **Needs confirming**, and editing, translating and answering the question confirms them. A quoted reply can still show a date, such as `{pod.expiryDate}`. An "Otherwise" or "In all other cases" step checks nothing, and a rule whose "Otherwise" step checks anything is listed. No steps are shown while a sentence is listed. Only sentences from the rule itself are listed; if the local AI reports a problem without naming one, a general message asks for a reword. A quoted reply can be up to 2,000 characters. Rewrite them and translate again. Editing the title or description also requires a fresh translation.

To try the draft before saving, enter a sample issue with an Emirates ID or application ID and select **Test rule with API**. The browser checks the returned permits and PoD cards and shows the reply, **Doesn't apply**, or the problem that stopped the check.

The finder's **Rule checks** section runs confirmed rules against the permits and PoD cards already fetched for the issue. **Request type** starts with the type detected from the issue. Changing it re-checks the rules using the same lookup results. Rules for that type and rules for any type can return a reply you can add or copy, a collapsed **doesn't apply** row, or a message explaining what prevented the check. A rule with a date condition is never run: it shows "Rules with a date or time condition aren't checked for now". A rule whose date check isn't confirmed (saved before the check and not yet cleared by it, or marked **Needs confirming**) is never run or shown here.

Older rules are marked **Needs confirming** and retain their previous matching behavior until an agent translates and saves them. They appear in the finder's **Matching rules (AI check)** section:

- **Description only:** a rule whose description matches is shown at once. Its card gives the reasons (match score and shared terms), the message, **Add to resolution** (appends the message to the resolution being added or edited), and **Copy message**.
- **With an AI check:** a rule whose description matches, or that has no description, is sent to the AI once the permit lookup finishes. The AI reads the rule, the masked issue, and the customer's data of the ticked kinds. It answers **applies**, **doesn't apply**, or **may apply**, with its reason (the fields it relied on) and a response for this customer based on the rule's message. The card shows both, labelled AI-written, with **Add AI response** and **Add rule message**. Rules the AI says don't apply are listed last and not counted. Checks run one at a time, about 2–7 seconds each.
- **AI check without data of the ticked kind** (no Emirates ID or application ID in the issue, or nothing found): a rule with a matching description is shown as a plain match, and an AI-only rule isn't shown.

**What the AI may see** (ADR 0002): before anything is sent, `src/server/rule-data.ts` withholds names, Emirates IDs, phone numbers, emails, PoD card numbers, plate, chassis and traffic numbers, and attachments, and masks any identifier left in the text. Fields such as dates, open or renewable flags, service, plate source and color, vehicle model, date of birth, gender, nationality ID and disability type are sent. The data goes only to the model on this machine and isn't stored or logged.

Text matching runs on the server with the local embedding model. Permit data reaches a model only through a rule's AI check. Rule text is masked like issues when saved. Rules are stored in `.local-data/rules.sqlite` with who saved and last edited each one.

### Import past issues

```sh
npm run import:resolutions -- path/to/pairs.csv --dry-run   # check the file
npm run import:resolutions -- path/to/pairs.csv
npm run import:resolutions -- path/to/pairs.csv --by sara.k   # attribute to a portal user
```

The CSV needs a header row with `issue` and `resolution` columns, and may add `service`, `case`, and `incident` (e.g. `INC33234`). Rows are masked like pasted issues. Invalid rows and rows already saved are skipped. Imported entries show "Saved by CSV import" unless `--by` names a portal user. The import writes to the same database as the portal (`.local-data/resolved-issues.sqlite`, or `PORTAL_DATA_DIR`).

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

## Privacy and local data

- **Mask coverage.** The server recognizes ASCII digits in `784-YYYY-NNNNNNN-C` and the compact 15-digit form `784YYYYNNNNNNNC`, provided there is no Unicode decimal digit immediately before or after the value. This is a shape check. Other separators, non-ASCII digits, and other personal information fall outside coverage. Calendar validity and checksums are unchecked. Both `784-0000-0000000-0` and `784000000000000` are deliberately invalid fixtures.
- **Mask lifetime.** The server replaces recognized values with opaque tokens before FTS5 and provider processing. Tokens are stable for the same spelling within a page session on one server instance. Compact and hyphenated spellings produce different tokens. The server masks the reply and can restore only tokens from that submission for local display. The raw lookup lives in memory for that request. Chat responses use `Cache-Control: no-store`.
- **Chat transcript.** The conversation stays in browser memory and is cleared on reload.
- **Resolution finder masking.** Before an issue or resolution is stored, embedded, searched, or summarized, the server replaces vehicle plates (letter or number code, digits, and emirate in common orders, plus any value written after "plate"), Emirates ID numbers (with or without separators), UAE phone numbers (`+971`, `00971`, or `0` prefixes), and email addresses with `[PLATE]`, `[EMIRATES_ID]`, `[PHONE]`, and `[EMAIL]`. Case numbers such as `CD0878112`, incident numbers such as `INC33234`, and permit application IDs such as `PSMCD-123456789`, are kept, so references trace back to their tickets. This is a pattern check. Names, addresses, and identifier formats it doesn't recognize are stored as written, so review pasted text. Pasted issues leave nothing behind unless you save them.
- **Redacted information.** Each finder result has a **Redacted information** section. It lists every value that was masked (type, value as pasted, replacement token, and whether it drove the permit lookup), notes the case number that was kept, and shows the text exactly as it was searched and saved. The values go back only to the signed-in agent who pasted them. They aren't stored, logged, or sent to any model.
- **Persistence.** Dev and preview share `.local-data/portal-users.sqlite` for accounts and sessions, `.local-data/resolved-issues.sqlite` for resolved issues, their embeddings, edit history, and attribution, `.local-data/rules.sqlite` for rules and their embeddings, and `.local-data/demo-rules.sqlite` for the built-in chat rules. Chat turns, selected profiles, and provider text stay out of SQLite. A `demo-verification.sqlite` file left over from earlier versions is no longer used and can be deleted.

## Known gaps

- Search uses rule titles and seeded phrases, a small set of built-in profiles, and a fixed set of profile facts. Coverage for paraphrases and new scenarios depends on the current demo rules.
- The masking filter has the limited coverage described above. Keep the demo on loopback and use synthetic data only. The default `Admin` / `admin123` sign-in stays valid until someone changes it by hand. Portal accounts are local to this machine. There's no single sign-on (UAE Pass or Entra ID), no multi-factor authentication, and no audit log of sign-ins. The session cookie isn't marked `Secure` because the portal runs on plain HTTP over loopback. Serve it over HTTPS before using it beyond this machine.
- Customer chat can't be reviewed, and its demo rules can't be edited in the portal. Ticket creation and notifications are outside Phase 1.
- The resolution finder's thresholds are provisional and need tuning on a real sample. Plate masking covers common UAE formats only. Only the resolution text of a resolved issue can be edited, the edit history isn't shown in the interface, and lookups aren't logged.
- The interface is English only, with no Arabic or right-to-left layout. Arabic issue text can still be matched by meaning through `bge-m3`.
- Deactivated resolved issues can't be reactivated.
- **Phase 2 browser automation** and **Phase 3 voice** are deferred.

## Project commands and entry points

| Command | Purpose |
| --- | --- |
| `npm run typecheck` | Check TypeScript types |
| `npm test` | Run the TypeScript and DOM tests |
| `npm run test:live` | Run the rule translation tests against `qwen2.5:14b` on local Ollama. They fail when Ollama or the model isn't there |
| `npm run build` | Typecheck and build assets to `dist/` |
| `npm run preview` | Serve the build with the local API |
| `npm run import:resolutions -- file.csv` | Import past issue/resolution pairs |
| `npm run tamm:probe -- <emiratesId>` | Check the permit service connection and print masked response structure |
| `npm run admin:reset-password` | Reset Admin (or `-- <username>`) to the default password `admin123` |

The browser entry point in `src/main.ts` calls `/api/chat`, `/api/auth`, `/api/resolutions`, `/api/permits`, and `/api/users`. Every response uses one envelope: `{ "success": true, "data": … }`, or `{ "success": false, "error": "…", "code"?: "…" }` with an error status. `vite.config.mjs` installs those routes in dev and preview. Set `PORTAL_DATA_DIR` to keep the SQLite files somewhere other than `.local-data/`. `src/server/resolution-service.ts` scores and saves resolved issues, `src/server/issue-text.ts` masks and prepares issue text, and `src/workspace-resolution-view.ts` renders the finder. `src/server/demo-rule-store.mjs` manages SQLite and FTS5, and `src/server/triage.ts` coordinates masking, deterministic triage, and provider formatting.
