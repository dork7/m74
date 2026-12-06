import { expect, it, vi } from "vitest";
import { createSupportService } from "../src/support";

it("passes the repository result and submitted text to the selected provider", async () => {
  const knowledge = { findExample: vi.fn(async () => "Fictional reference") };
  const provider = { reply: vi.fn(async () => "Scripted response") };
  const support = createSupportService(knowledge, provider);

  await expect(support.reply("Sample question")).resolves.toBe("Scripted response");
  expect(knowledge.findExample).toHaveBeenCalledWith("Sample question");
  expect(provider.reply).toHaveBeenCalledWith({
    message: "Sample question",
    example: "Fictional reference",
  });
});

it("masks submitted IDs and repository excerpts before calling adapters", async () => {
  // Both fixtures use the intentionally invalid year 0000.
  const submittedId = "784-0000-0000000-0";
  const exampleId = "784000000000000";
  const providerId = "784-0000-0000000-1";
  const knowledge = { findExample: vi.fn(async () => `Reference ${exampleId}`) };
  const provider = {
    reply: vi.fn(async ({ message, example }: { message: string; example: string | undefined }) =>
      `${message}; ${example}; ${providerId}`),
  };
  const support = createSupportService(knowledge, provider);

  const reply = await support.reply(`Review ${submittedId} and ${submittedId}`, "page-a");
  const [request] = provider.reply.mock.calls[0];
  const token = request.message.split(" ")[1];

  expect(token).toMatch(/^\[EMIRATES_ID:[a-p]{32}\]$/);
  expect(request.message).toBe(`Review ${token} and ${token}`);
  expect(knowledge.findExample).toHaveBeenCalledWith(request.message);
  expect(request.example).toMatch(/^Reference \[EMIRATES_ID:[a-p]{32}\]$/);
  const [displayMessage, displayExample, generatedToken] = reply.split("; ");
  expect(displayMessage).toBe(`Review ${submittedId} and ${submittedId}`);
  expect(displayExample).toBe(request.example);
  expect(generatedToken).toMatch(/^\[EMIRATES_ID:[a-p]{32}\]$/);
});

it("keeps tokens stable within a session and restores only the current submission", async () => {
  const invalidId = "784-0000-0000000-0";
  const knowledge = { findExample: async () => undefined };
  let previousToken = "";
  const provider = {
    async reply({ message }: { message: string }) {
      const reply = previousToken ? `${previousToken} ${message}` : message;
      previousToken = message;
      return reply;
    },
  };
  const support = createSupportService(knowledge, provider);

  expect(await support.reply(invalidId, "page-a")).toBe(invalidId);
  const firstToken = previousToken;
  expect(await support.reply(invalidId, "page-a")).toBe(`${invalidId} ${invalidId}`);
  expect(previousToken).toBe(firstToken);
  expect(await support.reply(invalidId, "page-b")).toBe(`${firstToken} ${invalidId}`);
  expect(previousToken).not.toBe(firstToken);
  const secondToken = previousToken;
  expect(await support.reply("Sample question", "page-b")).toBe(`${secondToken} Sample question`);
});
