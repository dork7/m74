# AI Customer Service Portal

Domain terms are in `GLOSSARY.md`; decisions in `docs/adr/`. Run, setup and API details are in `README.md`.

## Coding standards

Follow the `coding-standards` skill, adapted to this stack (plain TypeScript and DOM, Vite middleware, SQLite; no React, Next.js or zod):

- **Immutability** applies to shared state: data passed between functions, results already rendered, store records. Build new objects with spread. Arrays and elements built locally inside one function may be filled in place.
- **Named constants** for every limit, timeout and threshold. Input limits shared by the server and the forms live in `src/limits.ts`; forms get `maxLength`/`minLength` from `applyInputLimits`, never from HTML attributes. Module constants are camelCase (`maxIssueLookups`), matching the codebase.
- **Long functions**: keep single routines under 50 lines by extracting named steps. The `mountX` / `openXStore` / `createXService` factories are the module pattern and may run longer as long as each inner function stays short.
- **Validation** is hand-written per action (`boundedText`, patterns, `inputLimits`), returning a fixed user-facing message.
- **API responses** go through `sendJson` (server) and `requestJson` (browser), which own the `{ success, data }` / `{ success: false, error, code? }` envelope. Handlers pass only the payload or `{ error, code }`. API tests read responses with `readData` / `readError` from `tests/api-helpers.mjs`.
- **Files** are kebab-case. Tests that use Node APIs are `.mjs` (there are no Node type definitions); DOM tests are `.ts` with `// @vitest-environment jsdom`.
- **Errors** reach the user as fixed messages (`tammErrorMessages`, `resolutionMessages`). Upstream bodies, citizen data and credentials stay out of logs and error text, so error handlers return codes rather than calling `console.error`.

## Privacy rules

These protect citizen data; tests enforce them. Run `npm test` before committing.

- Mask identifiers with `src/server/issue-text.ts` before text is stored, embedded, searched or summarized. Case numbers stay as written (ADR 0001).
- Send text only to local models on `127.0.0.1` (`src/server/ollama-local.mjs`), and only masked text. `tests/llm-boundary.test.mjs` fails if a raw identifier or a withheld permit-service field reaches a model; extend it when adding a model call. Model output that drives an action (e.g. AI-found application IDs) is confirmed against the source text first (`confirmApplicationIds`).
- Permit-service (TAMM/ZHO) responses go to the signed-in agent only: never stored or logged. The single exception to "never sent to a model" is a rule's opt-in AI check (ADR 0002): the data is minimized by `src/server/rule-data.ts` first, and goes only to the local model. Credentials come from `.env` / `.env.staging` (staging) and `.env.production` (production) through `src/server/tamm-environments.mjs`; production calls stay lookups only (`readOnlyPaths`).
- Put every new workspace API behind `protectedRoutes` in `vite.config.mjs`.
