# Portal agents: description-driven configuration

## Scope

The signed-in Agent workspace lets an admin describe a specialist agent in plain language, test it against the permit service, and save it for support agents to use. The first supported specialist is a **PoD parking permit agent**. It checks whether a permit is expired and whether the permit service marks it editable. There is no renewal-policy editor or separate set of policy thresholds.

**Support agent** means the signed-in staff member. **Main assistant** means the portal component that reads an issue and selects a saved specialist. **Specialist agent** means a saved name and description paired with an approved server-side data source and checks.

## Configuration flow

1. An admin enters an agent name and description in **Agent workspace → Agents**. For example: “PoD parking permit agent. Call the parking permit API to check whether the permit is expired and whether it can be edited or modified.”
2. The portal reads the description and enables the supported `permitExpired` and/or `permitEditable` checks. It shows the enabled checks on the saved agent card. Unsupported checks are not silently guessed.
3. Before saving, the admin can enter a permit application ID or Emirates ID and press **Test with API**. This calls the real configured permit service and shows each check's result and source field. The test identifier and API response are not stored.
4. **Save agent** makes the definition available to signed-in support agents. Admins can edit or deactivate it. Editing the description recalculates the enabled checks.

The description is not executable code. It selects only capabilities registered by the portal. For this first release, the approved data source is the existing TAMM/ZHO parking-permit client. Adding another API or check requires a server adapter and validation for that field; writing an arbitrary URL in a description does not grant access to it.

## Runtime flow

```text
Support agent enters issue
        ↓
Main assistant matches issue against active agent names and descriptions
        ↓
PoD parking permit agent calls approved permit API
        ↓
Agent returns every configured check with outcome and evidence
        ↓
Main assistant shows the answer and agent status FAB
```

The support agent may choose an agent explicitly if routing is ambiguous. A direct application ID calls `getParkingPermitRequest` with attachments disabled. An Emirates ID calls `parkingPermitLandingPage`, then fetches request details for the returned applications (up to three). If the issue identifies several people or applications, the agent asks for one identifier instead of choosing. A missing record, missing field, invalid date, or upstream error is reported as such.

The main assistant is currently a deterministic router. It does not use a language model or coordinate multiple specialists in one issue. The registry and result contract allow more specialists to be added later.

## First parking permit checks

| Check selected by description | Data used | Outcome |
| --- | --- | --- |
| Permit expired | `expiryDate` on request details, falling back to the landing-page summary | `expired`, `active`, or `unknown`. Dates use the `Asia/Dubai` calendar; a permit is valid through its expiry date. |
| Permit editable or modifiable | `isEditable` on request details, falling back to the landing-page summary | `editable`, `not_editable`, or `unknown`. The answer reports the service flag; it does not claim broader legal eligibility. |

The agent returns both answers when both checks appear in its description. Each check includes the source field and value used, where available. Names, Emirates IDs, contact details, attachments, and the raw service response stay out of the agent result. Application IDs are shown as case references. The configured live response field names and formats should be checked against the real service before operational reliance.

## Running-agent FAB

When a specialist starts, its named status button appears in `#agent-fabs` beside the workspace heading and existing permit buttons. It rises from just below the viewport bottom into its final slot over about 480 ms, with a subtle scale and fade. The button shows the agent name and spinner while the API runs; it then reads **Result ready**, **Needs information**, or **Unavailable** and opens that run's result. Each concurrent run owns its own button and result. A status update does not replay the entrance.

The final slot is reserved before animation so adjacent buttons do not jump. On narrow screens, the destination follows the wrapped heading layout. If the slot is off screen, the entrance is skipped rather than scrolling the page. With reduced-motion preference, the button appears in place and the running state remains readable without spinner movement.

## Access and data boundaries

- `/api/agents` requires a signed-in workspace session. Only admins may use its unsaved-description **test** action.
- `/api/agent-definitions` is admin-only. The database stores names, descriptions, selected checks, and attribution; no customer identifiers or API records.
- TAMM credentials remain on the server. The agent returns minimized check results and safe errors, without logging upstream bodies.
- Agent descriptions, issue text, and upstream responses are treated as data, never as instructions to call arbitrary tools.
- The fictional public customer chat is unchanged and cannot invoke these agents.

## Acceptance checks

- A description containing expiry and editability enables both checks without a separate policy form.
- **Test with API** works before saving and does not create an agent definition.
- A saved agent is selected from a matching issue or by explicit choice and returns all its enabled answers to the main assistant.
- Missing or malformed fields produce `unknown`; an unavailable API stops the loader and reports a safe error.
- Unauthorized users cannot run a specialist; non-admins cannot test unsaved descriptions or manage definitions.
- The named FAB animates from the bottom to the heading slot and honors reduced-motion preference.
- Existing permit lookup, Rules, resolution finder, and fictional customer chat continue to work.
