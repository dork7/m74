// Fails the run early, with a clear message, when the local models the specs rely on are missing.
const tagsTimeoutMs = 5_000;

const requiredModels = () => [
  process.env.PORTAL_EMBED_MODEL ?? "bge-m3",
  process.env.PORTAL_SUMMARY_MODEL ?? "qwen2.5:14b",
];

const withTag = (name) => (name.includes(":") ? name : `${name}:latest`);

export default async function checkLocalModels() {
  const port = process.env.PORTAL_OLLAMA_PORT ?? "11434";
  let installed;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/tags`, { signal: AbortSignal.timeout(tagsTimeoutMs) });
    installed = new Set(((await response.json()).models ?? []).map((model) => withTag(model.name)));
  } catch {
    throw new Error(`E2E: Ollama isn't reachable on 127.0.0.1:${port}. Start it with \`ollama serve\`.`);
  }
  const missing = requiredModels().filter((name) => !installed.has(withTag(name)));
  if (missing.length) throw new Error(`E2E: pull the missing local models first: ${missing.map((name) => `ollama pull ${name}`).join(", ")}`);
}
