# Triage POC

Run `npm ci` and `npm run poc:rules`, then open <http://127.0.0.1:5180> (set `POC_PORT` to use another port). The POC has its own server, SQLite databases, and accounts in ignored `poc-rules/.local-data/`. It reads the repository `.env` for `TAMM_BASE_URL`, `TAMM_USERNAME`, and `TAMM_PASSWORD`. On first start, `Admin` is created with password `admin123` unless `POC_ADMIN_PASSWORD` is set.

Ollama must run locally at `127.0.0.1:11434` with `qwen2.5:14b`. It breaks down pasted resolutions and picks a ticket's issue type. Customer ticket data goes only to local Ollama. Code evaluates the ordered playbook, calls each lookup at most once per ticket, and stops at the first confirmed match. Unconfirmed fields in `fields.json` always produce `?`. If no cause matches, a technical fallback includes saved technical resolutions.

Run `npm run test:poc:rules` for the POC's fake lookup tests. Real resolutions and lookup data belong only in the ignored local data folder.

For local masked-resolution evaluation, place `eval-resolutions.txt` in `.local-data/` with blocks separated by a line containing `---`, then run `npm run poc:eval > /path/outside/repo/eval.md`. The evaluator uses only loopback Ollama. Optional local `eval-expectations.json` provides labels for scoring; both input files are ignored by Git.
