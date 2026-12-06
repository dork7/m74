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

export const sampleCases = [
  {
    id: "DEMO-01",
    title: "Application status is unclear",
    summary: "A sample application shows two different statuses.",
    observations: [
      "The summary says “In review.”",
      "The activity panel shows a newer “Follow-up needed” entry.",
    ],
    nextCheck: "Compare the timestamps in the sample summary and activity panel.",
  },
  {
    id: "DEMO-02",
    title: "Document is hard to read",
    summary: "A screen reader skips the contents of a sample document.",
    observations: [
      "The sample document contains scanned images of text.",
      "The demo case includes an HTML copy.",
    ],
    nextCheck: "Open the HTML copy and check that headings and document text are available.",
  },
  {
    id: "DEMO-03",
    title: "Equipment request is incomplete",
    summary: "A sample assistive equipment request is missing its equipment type.",
    observations: [
      "The sample summary shows an empty equipment type field.",
      "The case is still marked as a draft.",
    ],
    nextCheck: "Review the missing field on the fictional request checklist.",
  },
] as const;
