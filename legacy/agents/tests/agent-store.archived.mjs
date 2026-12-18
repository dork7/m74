import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openAgentStore } from "../src/server/agent-store.mjs";

it("stores agent descriptions and check names without customer records", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agent-store-"));
  const store = openAgentStore(join(directory, "agents.sqlite"));
  try {
    const definition = { name: "PoD parking permit agent", description: "Check permit expiry.", source: "parking-permit", checks: ["permitExpired"] };
    const saved = store.add(definition, "Admin");
    expect(store.active()).toHaveLength(1);
    expect(saved.checks).toEqual(["permitExpired"]);
    expect(store.edit(saved.id, { ...definition, description: "Check if permit is editable.", checks: ["permitEditable"] }, "Admin").checks).toEqual(["permitEditable"]);
    expect(store.deactivate(saved.id, "Admin").active).toBe(false);
    expect(store.active()).toEqual([]);
  } finally {
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});
