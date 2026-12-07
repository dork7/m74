# AI Customer Service Portal

A local, synthetic-data support demo for People of Determination. A customer asks a question, deterministic triage decides what can be answered, and a support agent reviews the outcome.

## People and data

**Customer**:
The person asking a question in Customer chat. In Phase 1 always fictional.
_Avoid_: User, citizen, client

**Support agent**:
The staff member using the Agent workspace to manage rules and review turns.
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
A support-agent-authored piece of practice guidance with a title, scenario, guidance text and an optional required Profile fact.
_Avoid_: Policy, article, FAQ, knowledge base entry

**Workspace-only rule**:
A Demo knowledge rule with no required Profile fact. It is visible to support agents but never supplies guidance in Customer chat.
_Avoid_: No-fact rule, general rule, universal rule

**Turn**:
One submitted customer message and the portal's reply to it.
_Avoid_: Message, exchange, interaction

**Triage outcome**:
The deterministic verdict for a Turn: `MATCHED`, `MISSING_USER_DATA` or `UNKNOWN_ESCALATE` (triage could not answer and recommends Escalation).
_Avoid_: Result, status, classification; calling `UNKNOWN_ESCALATE` itself "an escalation"

**Provider**:
The formatter that may phrase a `MATCHED` reply's introduction. It never decides the outcome or supplies guidance.
_Avoid_: AI, model, LLM, bot

## Resolution finder

**Resolved issue**:
A past support issue, with identifiers masked, paired with the resolution a Support agent recorded for it. Agent-facing only; it never answers customers directly.
_Avoid_: Ticket, incident, case, FAQ, knowledge article

**Resolution**:
The stored text explaining how a Resolved issue was settled. It is always shown word for word, never reworded by a model. Only a Support agent may edit it, and earlier versions are kept.
_Avoid_: Answer, fix, solution, response

**Suggested resolution**:
The Resolution of the best-matching Resolved issue, offered only when its match score clears the confidence threshold.
_Avoid_: Answer, recommendation, prediction

**Reference**:
A Resolved issue shown as evidence for, or a near miss against, a Suggested resolution, together with its score, shared terms and source case number when known.
_Avoid_: Source, citation, similar ticket

**Identifier masking**:
Replacing recognised personal identifiers (Emirates ID numbers, vehicle plates, phone numbers, emails) with placeholder tokens before text is stored, embedded or searched.
_Avoid_: Anonymisation (masking is a pattern check, not a guarantee), redaction

## Review

**Verification receipt**:
The signed record of how one Turn was triaged: outcome, rule, Profile facts checked, reason, and masking and Provider decisions.
_Avoid_: Log, audit entry, trace

**Human review**:
A Support agent's single disposition and note recorded against one Verification receipt.
_Avoid_: Override (an override is one kind of disposition), feedback

**Escalation**:
A Human review disposition in which a Support agent hands a Turn to human handling. Only a Support agent escalates; triage can only recommend it.
_Avoid_: Ticket, handoff, transfer

**Correction example**:
A Support agent's positive or negative example of expected handling, attached to one Verification receipt and kept for human reference only.
_Avoid_: Training data, feedback, label
