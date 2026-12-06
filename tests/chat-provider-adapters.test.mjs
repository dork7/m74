import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { chatProviderAdapters } from "../src/server/chat-provider-adapters.mjs";

const payload = { message: "What should I do about this fictional accessible copy?" };

afterEach(() => vi.unstubAllEnvs());

it.skipIf(process.platform === "win32")("runs Claude with the OS account identity and stored subscription auth in a scrubbed environment", async () => {
  const directory = await mkdtemp(join(tmpdir(), "portal-cli-test-"));
  try {
    await writeFile(join(directory, "claude"), `#!/bin/sh
if [ "$USER" != '${userInfo().username}' ] || [ -n "$ANTHROPIC_API_KEY" ]; then exit 1; fi
case "$*" in
  *'auth status') printf '{"loggedIn":true,"authMethod":"claude.ai"}';;
  *) read -r message; [ "$message" = '${JSON.stringify(payload)}' ] || exit 1; printf 'next-step\\n';;
esac
`, { mode: 0o700 });
    vi.stubEnv("PATH", directory);
    vi.stubEnv("PORTAL_CLAUDE_BIN", undefined);
    vi.stubEnv("USER", undefined);
    vi.stubEnv("ANTHROPIC_API_KEY", "fake-test-key");

    await expect(chatProviderAdapters.claude(payload)).resolves.toBe("next-step");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it.skipIf(process.platform === "win32")("checks Codex auth before passing the message to an ephemeral invocation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "portal-cli-test-"));
  try {
    const command = join(directory, "codex");
    await writeFile(command, `#!/bin/sh
[ -z "$OPENAI_API_KEY" ] || exit 1
[ "$CODEX_HOME" = '${directory}' ] || exit 1
case "$1:$2" in
  login:status) printf 'Logged in using ChatGPT\\n' >&2;;
  exec:--ephemeral)
    read -r instructions
    read -r blank
    read -r message || :
    [ "$message" = '${JSON.stringify(payload)}' ] || exit 1
    printf 'next-step\\n'
    ;;
  *) exit 1;;
esac
`, { mode: 0o700 });
    vi.stubEnv("PATH", directory);
    vi.stubEnv("PORTAL_CODEX_BIN", command);
    vi.stubEnv("PORTAL_CODEX_HOME", directory);
    vi.stubEnv("OPENAI_API_KEY", "fake-test-key");
    await expect(chatProviderAdapters.codex(payload)).resolves.toBe("next-step");

    await writeFile(command, `#!/bin/sh
[ "$1:$2" = login:status ] && { printf 'Logged in using an API key\\n' >&2; exit 0; }
printf 'Unexpected invocation\\n' >&2
exit 1
`, { mode: 0o700 });
    await expect(chatProviderAdapters.codex(payload)).rejects.toThrow("login-required");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("returns a safe code when the configured Ollama model is missing", async () => {
  const server = createServer((request, response) => {
    request.resume();
    response.writeHead(404).end(JSON.stringify({ error: "test-only details" }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  vi.stubEnv("PORTAL_OLLAMA_PORT", String(server.address().port));
  try {
    await expect(chatProviderAdapters.ollama(payload)).rejects.toThrow("model-unavailable");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
