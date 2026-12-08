# Archived portal agent prototype

<!-- Archived 2026-12-08 after deciding to explore rule-driven checks in the live portal. -->

This folder preserves the description-driven PoD parking permit agent prototype for possible reuse. It is **not connected to the running portal**. The live Rules feature remains in place; this archive does not add API-backed checks to Rules.

## What is here

- `src/agents.ts` and `src/workspace-agents-view.ts`: browser contracts, agent form, API test flow, results, and running-agent FAB.
- `src/server/`: description parsing, definition store, routing, and parking permit checks.
- `ui/agent-fragments.html` and `ui/agent-fab.css`: the removed tab, form, result sheet, and FAB animation. The HTML fragments came from `index.html` and contain separate insertion points.
- `tests/`: the agent-specific tests as they ran before archival. Their `.test` segment was renamed to `.archived` so the active Vitest run does not collect them.
- `docs/portal-agents-spec.md`: the original feature specification.

## Restoring it

Copy the archived `src/` and `tests/` files back to their matching paths, renaming each test's `.archived` segment to `.test`. The archived source keeps its original relative imports, so it is intended to run from those paths. Reinsert the UI fragments into `index.html`: the FAB beside `#permit-fabs`, the tab beside the Rules tab, `#panel-agents` before `#panel-users`, and `#agent-sheet` after the permit sheet. Add the CSS fragment beside the permit FAB styles in `src/style.css`.

Wire `src/main.ts` to the two API adapters (`/api/agents`, `/api/agent-definitions`) and mount `mountAgents` for signed-in users, passing the definitions API only for admins. In `vite.config.mjs`, open and close `agents.sqlite` with the other stores, create `createAgentOrchestrator(store, createParkingPermitAgent(tamm))`, register the two routes, and restrict definition management to admins. Restore the agent input and body limits in `src/limits.ts`. Recheck the permit API field contract before using expiry or editability results with real records, then run the tests and build.

The archived tests and source are a reference snapshot, not part of the active build or test suite. Existing `.local-data/agents.sqlite`, if present, was not moved or deleted; it may contain saved definitions from earlier runs.
