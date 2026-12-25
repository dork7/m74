// Shared set-up for the live model tests. They run only with PORTAL_LIVE_MODEL=1 (npm run test:live), and then fail,
// rather than skip or pass, when Ollama on 127.0.0.1 or the summary model isn't there.
import { get } from "node:http";
import { summaryModel } from "../src/server/ollama-local.mjs";

export const isLive = process.env.PORTAL_LIVE_MODEL === "1";
const tagsTimeoutMs = 5_000;

function installedModels() {
  const port = Number(process.env.PORTAL_OLLAMA_PORT ?? 11434);
  return new Promise((resolve, reject) => {
    const request = get({ host: "127.0.0.1", port, path: "/api/tags", timeout: tagsTimeoutMs }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => {
        try {
          resolve(JSON.parse(body).models.map(({ name }) => name));
        } catch {
          reject(new Error(`Ollama on 127.0.0.1:${port} returned an unreadable model list.`));
        }
      });
    });
    request.on("timeout", () => request.destroy(new Error(`Ollama on 127.0.0.1:${port} didn't answer.`)));
    request.on("error", (error) => reject(new Error(`Ollama on 127.0.0.1:${port} is unreachable: ${error.message}`)));
  });
}

/** Throws when the live model can't be used, so a live test fails instead of passing without it. */
export async function requireLiveModel() {
  const models = await installedModels();
  if (!models.includes(summaryModel())) throw new Error(`Ollama doesn't have ${summaryModel()}. Pull it, then run the live tests again.`);
}
