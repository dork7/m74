import type { VerificationReceipt } from "./verification";

export const chatProviders = {
  mock: "Mock demo",
  local: "Local AI (llama.cpp)",
  ollama: "Ollama",
  claude: "Claude (subscription CLI)",
  codex: "Codex (subscription CLI)",
} as const;

export type ChatProvider = keyof typeof chatProviders;

export function isChatProvider(value: unknown): value is ChatProvider {
  return typeof value === "string" && Object.hasOwn(chatProviders, value);
}

export const providerIssueMessages = {
  configuration: "Check the provider’s server configuration.",
  "runtime-unavailable": "Check that the local runtime is listening on its configured loopback port.",
  "model-unavailable": "Set PORTAL_OLLAMA_MODEL to an installed local model and restart the portal.",
  "cli-unavailable": "Make the subscription CLI executable available to the portal server.",
  "login-required": "Sign in to the provider’s CLI with your subscription using the portal’s configured CLI home.",
  "subscription-limit": "The subscription has reached its usage limit. Try again after the limit resets.",
  "request-failed": "The selected provider could not complete the request.",
  timeout: "The selected provider timed out.",
  "invalid-response": "The selected provider returned an unexpected format.",
} as const;

export type ProviderIssue = keyof typeof providerIssueMessages;

export function isProviderIssue(value: unknown): value is ProviderIssue {
  return typeof value === "string" && Object.hasOwn(providerIssueMessages, value);
}

export interface ChatReply {
  displayReply: string;
  providerStatus?: "used" | "skipped" | "unavailable";
  providerIssue?: ProviderIssue;
  receipt?: VerificationReceipt;
  receiptProof?: string;
}

