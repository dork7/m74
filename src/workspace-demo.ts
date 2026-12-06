export const demoClassification = "Synthetic · Non-official";

export interface SyntheticProfile {
  readonly id: string;
  readonly classification: typeof demoClassification;
  readonly supportNeeds: readonly string[];
  readonly equipment: readonly string[];
}

export const syntheticProfiles: readonly SyntheticProfile[] = [
  {
    id: "DEMO-POD-01",
    classification: demoClassification,
    supportNeeds: ["Screen-reader-friendly documents", "Keyboard navigation"],
    equipment: ["Screen reader", "Refreshable braille display"],
  },
  {
    id: "DEMO-POD-02",
    classification: demoClassification,
    supportNeeds: ["Live captions", "Written follow-up"],
    equipment: ["Hearing aids", "Caption display"],
  },
  {
    id: "DEMO-POD-03",
    classification: demoClassification,
    supportNeeds: ["Step-free routes", "Space to maneuver"],
    equipment: ["Powered wheelchair", "Transfer board"],
  },
  {
    id: "DEMO-POD-04",
    classification: demoClassification,
    supportNeeds: ["Plain-language prompts", "Extra time to respond"],
    equipment: ["Speech-generating device", "Stylus"],
  },
];

export interface DemoRuleFields {
  title: string;
  scenario: string;
  guidance: string;
  requiredFact: DemoProfileFact | null;
}

export interface DemoKnowledgeRule extends Readonly<DemoRuleFields> {
  readonly id: string;
  readonly classification: typeof demoClassification;
  readonly active: boolean;
}

export const demoProfileFacts = {
  screenReaderDocuments: "Screen-reader-friendly documents",
  writtenFollowUp: "Written follow-up",
  assistiveEquipment: "Assistive equipment type",
} as const;

export type DemoProfileFact = keyof typeof demoProfileFacts;

export interface DemoRuleStore {
  list(): DemoKnowledgeRule[] | Promise<DemoKnowledgeRule[]>;
  create(fields: DemoRuleFields): string | Promise<string>;
  edit(id: string, fields: DemoRuleFields): void | Promise<void>;
  deactivate(id: string): void | Promise<void>;
}

export const seedRules: readonly (DemoRuleFields & { aliases: string })[] = [
  {
    title: "Accessible document copy",
    scenario: "A fictional customer reports that a sample scan is unreadable with a screen reader.",
    guidance: "Open the accompanying sample HTML copy and check that its headings and text can be read.",
    requiredFact: "screenReaderDocuments",
    aliases: "accessible copy|screen reader friendly copy|sample scan",
  },
  {
    title: "Written follow-up",
    scenario: "A fictional customer requests a written recap of a practice support conversation.",
    guidance: "Draft a short recap using only the discussion points from the practice scenario.",
    requiredFact: "writtenFollowUp",
    aliases: "written recap|written summary",
  },
  {
    title: "Equipment request draft",
    scenario: "A fictional equipment request draft has a blank equipment type field.",
    guidance: "Review the practice draft and ask which equipment type belongs in the sample field.",
    requiredFact: "assistiveEquipment",
    aliases: "equipment request",
  },
];

export function createDemoRuleStore() {
  const rules = new Map<string, DemoKnowledgeRule>();
  let nextId = 1;

  function create(fields: DemoRuleFields) {
    const id = `DEMO-RULE-${String(nextId++).padStart(2, "0")}`;
    rules.set(id, { ...fields, id, classification: demoClassification, active: true });
    return id;
  }

  for (const { title, scenario, guidance, requiredFact } of seedRules) {
    create({ title, scenario, guidance, requiredFact });
  }

  return {
    list: () => Array.from(rules.values()),
    create,
    edit(id: string, fields: DemoRuleFields) {
      const rule = rules.get(id);
      if (rule) rules.set(id, { ...fields, id, classification: rule.classification, active: rule.active });
    },
    deactivate(id: string) {
      const rule = rules.get(id);
      if (rule) rules.set(id, { ...rule, active: false });
    },
  };
}
