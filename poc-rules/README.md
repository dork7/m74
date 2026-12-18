# Rules POC

Run `npm ci` and `npm run poc:rules`, then open <http://127.0.0.1:5180>. The POC has its own server, SQLite databases, and accounts in the ignored `poc-rules/.local-data/` directory. It reads the repository `.env` for `TAMM_BASE_URL`, `TAMM_USERNAME`, and `TAMM_PASSWORD`. The initial Admin account is `Admin` with password `admin123`, or `POC_ADMIN_PASSWORD` when set before first start. Change it for any shared machine.

Ollama must be listening on `127.0.0.1:11434` with `qwen2.5:14b` and `bge-m3`. Extraction sends the pasted resolution and the static `fields.json` field list to local Ollama. Issue checking sends customer text and lookup responses only to that local Ollama server. The checking agent must request the named lookup tool; the server caches each lookup once per issue and verifies its quoted field value against the response.

Use `npm run test:poc:rules` for the POC tests. Tests use made-up data and fake lookups. The local SQLite databases and `.env` are ignored by Git.
