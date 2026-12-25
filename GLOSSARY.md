# AI Customer Service Portal

A local, synthetic-data support demo for People of Determination. A customer asks a question, deterministic triage decides what can be answered, and a support agent reviews the outcome.

## People and data

**Customer**:
The person asking a question in Customer chat. In Phase 1 always fictional.
_Avoid_: User, citizen, client

**Support agent**:
The staff member using the Agent workspace to find, record and correct Resolutions.
_Avoid_: Admin, operator, reviewer

**Account**:
A Support agent's portal sign-in. Every saved, edited or deactivated Resolution is attributed to the Account that did it.
_Avoid_: User (ambiguous with Customer), login, profile

**Admin**:
A Support agent whose Account may also add, disable and reset other Accounts.
_Avoid_: Superuser, manager, owner

**Synthetic profile**:
A built-in fictional customer record (`DEMO-POD-01`…`04`) listing support needs and assistive equipment.
_Avoid_: User profile, customer record, account

**Profile fact**:
One named yes/no/unknown attribute read from a Synthetic profile, such as "Screen-reader-friendly documents".
_Avoid_: Attribute, field, eligibility

## Answering

**Demo knowledge rule**:
A built-in piece of practice guidance for Customer chat, with a title, scenario, guidance text and a required Profile fact.
_Avoid_: Policy, article, FAQ, knowledge base entry

**Turn**:
One submitted customer message and the portal's reply to it.
_Avoid_: Message, exchange, interaction

**Triage outcome**:
The deterministic verdict for a customer chat Turn: `MATCHED`, `MISSING_USER_DATA` or `UNKNOWN_ESCALATE` (triage could not answer and recommends a human).
_Avoid_: Result, status, classification

**Provider**:
The formatter that may phrase a `MATCHED` reply's introduction. It never decides the outcome or supplies guidance.
_Avoid_: AI, model, LLM, bot

## Resolution finder

**Incident number**:
The ticketing system's incident reference, written "INC" and 4–12 digits (e.g. `INC33234`). Detected in a pasted issue and saved with the Resolved issue, separately from the source case number; kept as written, not masked.
_Avoid_: Case number (that is the CD…/CS… reference), ticket ID

**Resolved issue**:
A past support issue, with identifiers masked, paired with the resolution a Support agent recorded for it. Agent-facing only; it never answers customers directly.
_Avoid_: Ticket, incident, case, FAQ, knowledge article

**Rule**:
Agent-written guidance with a message to use in Resolutions. It applies to an issue when its "applies when" description matches the issue text, and/or when its AI check finds that it applies to the customer's permit or PoD data (with both, the AI is asked only when the description matches). Any Support agent may add, edit, or deactivate one.
_Avoid_: Demo knowledge rule (the built-in Customer chat guidance), policy, business rule

**AI check**:
A Rule's opt-in step in which the local AI reads the rule, the masked issue and the customer's permit and/or PoD data (identity fields, contact details, card and plate numbers, and attachments withheld) and answers whether the rule applies, with a reason and a response for that customer. The response is AI-written and shown as such.
_Avoid_: AI verification, auto-resolution

**Resolution**:
The stored text explaining how a Resolved issue was settled. It is always shown word for word and never changed by a model. Only a Support agent may edit it, possibly by adopting Suggested wording and saving it, and earlier versions are kept (ADR 0003).
_Avoid_: Answer, fix, solution, response

**Style warning**:
A breach of TAMM's writing guidelines (`docs/resolution-writing-guidelines.md`) that the pattern-based style check finds in a Resolution or Rule message while it is written, such as a greeting, a US spelling or a date with slashes. Some come with a Fix that has exactly one correct answer. Warnings never block saving.
_Avoid_: Error, validation, lint

**Suggested wording**:
A local model's rewrite of an agent's masked draft (a Resolution or Rule message) to the writing guidelines. It is shown beside the draft for the agent to use or dismiss, and is refused if it adds facts the draft doesn't have. It is never stored by itself.
_Avoid_: Suggested resolution (that is a stored Resolution found by search), AI fix, auto-correct

**Source resolution**:
A generic resolution from the knowledge base owner, matched by symptom or cause and not tied to one case or service. Imported from text (`npm run import:source-resolutions`, or pasted in the Agent workspace's **Import resolutions** tab), with identifiers and application IDs masked and the rest stored word for word, optionally with the fields Issue type, When, Check, Outcome and Explanation. Stored in `source-resolutions.sqlite`, which the Rules portal reads.
_Avoid_: Resolved issue (a past issue paired with its Resolution), Rule, knowledge article

**Suggested resolution**:
The Resolution of the best-matching Resolved issue, offered only when its match score clears the confidence threshold.
_Avoid_: Answer, recommendation, prediction

**Reference**:
A Resolved issue shown as evidence for, or a near miss against, a Suggested resolution, together with its score, shared terms, and source case and incident numbers when known.
_Avoid_: Source, citation, similar ticket

**Identifier masking**:
Replacing recognised personal identifiers (Emirates ID numbers, vehicle plates, phone numbers, emails) with placeholder tokens before text is stored, embedded or searched.
_Avoid_: Anonymisation (masking is a pattern check, not a guarantee), redaction

**Application ID**:
The permit service's `zhoApplicationId` for one parking-permit request, written as a three- to six-letter service code, a hyphen and nine digits (e.g. `PSMCD-123456789`, `PPOD-202600001`). Written in an issue, it triggers a permit lookup; like a case number, it is kept as written rather than masked.
_Avoid_: Permit number (that is the `referenceNumber` / ITC reference shown on the permit)
