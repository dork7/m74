import { createPrivacyBoundary } from "./server/privacy.ts";

export interface KnowledgeRepository {
  findExample(message: string): Promise<string | undefined>;
}

export interface ReplyProvider {
  reply(request: { message: string; example: string | undefined }): Promise<string>;
}

export function createSupportService(knowledge: KnowledgeRepository, provider: ReplyProvider) {
  const forTurn = createPrivacyBoundary();

  return {
    async reply(message: string, sessionId: string = crypto.randomUUID()): Promise<string> {
      const privacy = forTurn(sessionId);
      const maskedMessage = await privacy.maskSubmittedMessage(message);
      const example = await knowledge.findExample(maskedMessage);
      const reply = await provider.reply({
        message: maskedMessage,
        example: example === undefined ? undefined : await privacy.mask(example),
      });
      return privacy.rehydrateForLocalDisplay(await privacy.mask(reply));
    },
  };
}
