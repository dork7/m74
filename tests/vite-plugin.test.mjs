import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import config from "../vite.config.mjs";

afterEach(() => vi.unstubAllEnvs());

it("installs the local API from the plugin hooks without returning a value Vite would call", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vite-plugin-"));
  vi.stubEnv("VITEST", "");
  vi.stubEnv("PORTAL_DATA_DIR", directory);
  vi.stubEnv("PORTAL_ADMIN_PASSWORD", "plugin-test-password");
  try {
    const [plugin] = config.plugins;
    for (const hook of ["configureServer", "configurePreviewServer"]) {
      const handlers = [];
      const closers = [];
      const server = {
        config: { root: directory, logger: { warn() {} } },
        middlewares: { use: (fn) => handlers.push(fn) },
        httpServer: { once: (_event, fn) => closers.push(fn) },
      };
      expect(plugin[hook](server)).toBeUndefined();
      expect(handlers).toHaveLength(1);
      // Closing straight away must not race the default Admin being created.
      for (const close of closers) close();
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
