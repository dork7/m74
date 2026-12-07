import type { KnowledgeRepository, ReplyProvider } from "./support";

const examples = [
  {
    question: "How do I check my application status?",
    keywords: /\b(status|progress)\b/i,
    reply: "In this fictional scenario, open the sample application summary and look for its latest status.",
  },
  {
    question: "Can I get an accessible copy of a document?",
    keywords: /\b(accessible|document|screen reader|large print)\b/i,
    reply: "In this fictional scenario, tell demo support whether you need a screen-reader-friendly or large-print copy.",
  },
  {
    question: "How do I review an equipment request?",
    keywords: /\b(equipment|wheelchair)\b/i,
    reply: "In this fictional scenario, open the sample equipment request and review its summary before selecting a next step.",
  },
];

export const sampleQuestions = examples.map(({ question }) => question);

export const demoKnowledge: KnowledgeRepository = {
  async findExample(message) {
    const matches = examples.filter(({ keywords }) => keywords.test(message));
    return matches.length === 1 ? matches[0].reply : undefined;
  },
};

export const scriptedProvider: ReplyProvider = {
  async reply({ example }) {
    return example ?? "I only have scripted examples for this demo. Try one of the sample questions.";
  },
};
