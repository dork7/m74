// "Describe a rule": the owner writes a rule in plain words; the local model maps it onto known fact paths and ops,
// and code checks every part. Anything that does not map exactly becomes a question for the owner, never a guess.
import { operators, comparisonOps, comparisonTarget, comparable } from './engine.mjs';
import { exampleOf } from './catalog.mjs';
import { teams, unaryOps } from './suggest.mjs';

const maxDescriptionChars = 1000;
const maxFacts = 220;
const maxCandidates = 6;
const maxNameChars = 120;
const maxReplyChars = 1500;
const dateOps = new Set(['dateBeforeToday', 'dateOnOrAfterToday']);
const booleanText = new Set(['true', 'false']);
// Symbols the model sometimes writes instead of op names; each maps to exactly one op.
const symbolOps = { '>': 'greaterThan', '>=': 'atLeast', '≥': 'atLeast', '<': 'lessThan', '<=': 'atMost', '≤': 'atMost', '=': 'equals', '==': 'equals', '!=': 'notEquals', '≠': 'notEquals' };

const nameStopWords = new Set(['the', 'and', 'customer', 'service', 'team', 'permit', 'to', 'or', 'a']);

/** Whether the description names a team or issue type: by a distinctive word of it ("Q-Mobility", "renew", "vehicle"). */
function mentions(description, name) {
  const text = description.toLowerCase();
  return name.toLowerCase().split(/[^a-z0-9-]+/).filter((w) => w.length > 2 && !nameStopWords.has(w)).some((w) => text.includes(w.replace(/e$/, '')));
}

export function checkDescription(text) {
  const description = String(text ?? '').trim();
  if (!description) throw new Error('Describe the rule first.');
  if (description.length > maxDescriptionChars) throw new Error(`Keep the description under ${maxDescriptionChars} characters.`);
  return description;
}

/** The type of a fact from a sample value: boolean, number, date, text, or unknown when there is no sample. */
export function factType(value) {
  if (value === undefined || value === null || value === '') return 'unknown';
  if (typeof value === 'boolean' || booleanText.has(String(value).toLowerCase())) return 'boolean';
  const c = comparable(value);
  return c ? c.kind : 'text';
}

/**
 * Known facts for the prompt and the checks: the fetched response's facts first, then the catalog.
 * Examples are masked; types come from the real value when there is one.
 */
export function knownFactList(runFacts, catalog) {
  const byFact = new Map();
  for (const [fact, value] of Object.entries(runFacts ?? {})) {
    if (fact.startsWith('lookup.')) continue;
    byFact.set(fact, { fact, type: factType(value), example: exampleOf(fact, value ?? ''), label: '', fetched: true });
  }
  for (const item of catalog) {
    const known = byFact.get(item.fact);
    if (known) byFact.set(item.fact, { ...known, label: item.label ?? '' });
    else byFact.set(item.fact, { fact: item.fact, type: factType(item.example), example: exampleOf(item.fact, item.example ?? ''), label: item.label ?? '', fetched: false });
  }
  return [...byFact.values()].slice(0, maxFacts);
}

export function buildDescribePrompt({ description, api, facts, issueTypes }) {
  return [
    'You turn a support-desk rule written in plain words into a structured rule. A rule matches a ticket when ALL its conditions hold.',
    api ? `The owner just fetched data from "${api.name}" (${api.endpoint}).` : '',
    'Fact paths you may use (path | type | label | masked example; "fetched" means it is in the data just fetched):',
    ...facts.map((f) => `- ${f.fact} | ${f.type} | ${f.label || '-'} | ${f.example || '-'}${f.fetched ? ' | fetched' : ''}`),
    'Operators:',
    '- equals (=), notEquals (!=): value is a text, number, true/false or date',
    '- greaterThan (>), atLeast (>=), lessThan (<), atMost (<=): numbers or dates; value is a number, a date YYYY-MM-DD, "today", "today + N", "today - N" (days), or another fact path',
    '- oneOf: comma-separated values; contains: text',
    '- isTrue, isFalse, isEmpty, isNotEmpty, exists, missing: no value',
    '- dateBeforeToday, dateOnOrAfterToday: optional day offset',
    `Issue types: ${issueTypes.join(' | ')} | any (use "any" unless the description names one)`,
    `Teams: ${teams.join(' | ')} (use "" if the description names no team)`,
    'Use ONLY fact paths from the list, copied exactly. "Not active" means permit.inActiveList isFalse. A negation like "not renewable" means isFalse on the flag, or notEquals.',
    'Dates: express them only with the operators above (e.g. "expires in more than 30 days" = expiryDate greaterThan "today + 30").',
    'If a part of the description cannot be mapped exactly to one fact, operator and value, do NOT guess: leave it out of conditions and add a question with up to 6 candidate fact paths.',
    'Do not add a condition merely because a field appears in the fetched data. Each condition must be explicitly stated by the owner in the description.',
    'The reply is text for the support agent and may use placeholders {fact.path} from the list. Write a reply only if the description implies one.',
    'Answer with JSON only: {"name":"short rule name","issueType":"...","conditions":[{"fact":"...","op":"...","value":"..."}],"team":"...","reply":"...","questions":[{"text":"...","options":["fact.path"]}]}',
    `Description: ${description}`,
  ].filter(Boolean).join('\n');
}

/** Fact paths that look like what the model meant (same last segment, or sharing a word), for the owner to pick from. */
function candidatesFor(name, facts) {
  const lastRaw = String(name).split('.').pop();
  const last = lastRaw.toLowerCase();
  const words = lastRaw.split(/(?=[A-Z])|[^a-z0-9]+/i).map((w) => w.toLowerCase()).filter((w) => w.length > 2);
  const scored = facts.map((f) => {
    const tail = f.fact.split('.').pop().toLowerCase();
    const score = tail === last ? 10 : last.length > 3 && tail.startsWith(last) ? 8 : words.filter((w) => f.fact.toLowerCase().includes(w)).length;
    return { fact: f.fact, score };
  }).filter((x) => x.score > 0);
  return scored.sort((a, b) => b.score - a.score).slice(0, maxCandidates).map((x) => x.fact);
}

/** Checks the value against the op and the fact's type. Returns null when fine, or the question text. */
function valueProblem(op, value, fact, factsByPath) {
  const type = factsByPath.get(fact)?.type ?? 'unknown';
  if (unaryOps.has(op)) {
    if ((op === 'isTrue' || op === 'isFalse') && !['boolean', 'unknown'].includes(type)) return `${fact} is a ${type}, not true/false. Which test do you mean?`;
    return null;
  }
  if (dateOps.has(op)) {
    if (!['date', 'unknown'].includes(type)) return `${fact} is a ${type}, not a date. Which test do you mean?`;
    return value === '' || /^[+-]?\d+$/.test(value) ? null : `"${value}" is not a day offset. How many days from today?`;
  }
  if (!value) return `What value should ${fact} be compared with?`;
  if (op in comparisonOps) {
    const target = comparisonTarget(value, {});
    if (!target) return `"${value}" is not a number, a date, today ± N days or a fact. What should ${fact} be compared with?`;
    const targetType = target.missing ? factsByPath.get(target.fact)?.type : target.kind;
    if (target.missing && !factsByPath.has(target.fact)) return `Which field do you mean by "${target.fact}"? Pick one.`;
    if (!['number', 'date'].includes(type) && type !== 'unknown') return `${fact} is a ${type}; it can't be compared with > or <. Which test do you mean?`;
    if (type !== 'unknown' && targetType && targetType !== 'unknown' && targetType !== type) return `${fact} is a ${type} but "${value}" is a ${targetType}. What should it be compared with?`;
    return null;
  }
  if (op === 'equals' || op === 'notEquals') {
    if (type === 'boolean' && !booleanText.has(value.toLowerCase())) return `${fact} is true/false; "${value}" is neither. Which do you mean?`;
    if (type === 'number' && comparable(value)?.kind !== 'number') return `${fact} is a number; "${value}" is not. Which number?`;
    if (type === 'date' && comparable(value)?.kind !== 'date') return `${fact} is a date; "${value}" is not a date. Which date (or use > / < with today ± N)?`;
  }
  return null;
}

// Words that carry no meaning in a flag's name ("isRenewable" -> "renewable", "inActiveList" -> "active").
const flagFillerWords = new Set(['is', 'in', 'has', 'can', 'be', 'list', 'flag']);
const negationBefore = String.raw`(?:(?:not|non|isn't|isnt|no longer|never)[\s-]*|un|in)`;

/** True/false the description states for a flag, or null when it does not mention the flag. */
export function statedPolarity(fact, description) {
  const words = fact.split('.').pop().split(/(?=[A-Z])/).map((w) => w.toLowerCase()).filter((w) => w.length > 2 && !flagFillerWords.has(w));
  const text = description.toLowerCase();
  for (const word of words) {
    if (new RegExp(`\\b${negationBefore}${word}`).test(text)) return false;
    if (new RegExp(`\\b${word}\\b`).test(text)) return true;
  }
  return null;
}

function testedPolarity({ op, value }) {
  if (op === 'isTrue' || (op === 'equals' && value.toLowerCase() === 'true') || (op === 'notEquals' && value.toLowerCase() === 'false')) return true;
  if (op === 'isFalse' || (op === 'equals' && value.toLowerCase() === 'false') || (op === 'notEquals' && value.toLowerCase() === 'true')) return false;
  return null;
}

// Words that name where a fact comes from, so "the PoD card expiry" picks pod.expiryDate over permit.expiryDate.
const sourceWords = {
  request: /\b(request|application)\b/i,
  permit: /\bpermit\b/i,
  pod: /\b(pod|people of determination|determination card)\b/i,
  vehicle: /\b(vehicle|car|plate)\b/i,
};

/** Other date facts with the same name from another source, when the description does not say which source it means. */
function ambiguousSource(fact, facts, factsByPath, description) {
  if (factsByPath.get(fact)?.type !== 'date') return [];
  const [source, ...rest] = fact.split('.');
  const tail = rest.join('.');
  const siblings = facts.filter((f) => f.fact !== fact && f.fact.split('.').slice(1).join('.') === tail && ['date', 'unknown'].includes(f.type));
  if (!siblings.length || sourceWords[source]?.test(description)) return [];
  return [fact, ...siblings.map((f) => f.fact)].slice(0, maxCandidates);
}

/** Checks one condition. Returns {condition} or {question}. */
function checkCondition(raw, index, factsByPath, facts, description = '') {
  const confirmed = raw?.confirmed === true;
  const fact = String(raw?.fact ?? '').trim();
  const rawOp = String(raw?.op ?? '').trim();
  const op = symbolOps[rawOp] ?? rawOp;
  const value = unaryOps.has(op) ? '' : String(raw?.value ?? '').trim();
  const condition = { fact, op, value };
  if (!factsByPath.has(fact)) return { question: { kind: 'fact', index, condition, text: `Which field do you mean by "${fact || 'this part'}"? Pick one.`, options: candidatesFor(fact, facts) } };
  if (!operators.includes(op)) return { question: { kind: 'op', index, condition, text: `"${op}" is not a known test for ${fact}. Which test do you mean?`, options: operators } };
  const problem = valueProblem(op, value, fact, factsByPath);
  if (problem) return { question: { kind: 'value', index, condition, text: problem, options: [] } };
  const sameName = confirmed ? [] : ambiguousSource(fact, facts, factsByPath, description);
  if (sameName.length) return { question: { kind: 'fact', index, condition, text: `Your description could mean more than one date (${sameName.join(", ")}). Which one do you mean?`, options: sameName } };
  const stated = statedPolarity(fact, description);
  const tested = testedPolarity(condition);
  if (!confirmed && tested !== null && stated === null) {
    return { question: { kind: 'grounding', index, condition, text: `The description does not clearly say whether ${fact} is true or false. Clarify this condition in words.`, options: [] } };
  }
  if (!confirmed && (op === 'equals' || op === 'notEquals') && value && !['true','false'].includes(value.toLowerCase()) && !description.toLowerCase().includes(value.toLowerCase())) {
    return { question: { kind: 'grounding', index, condition, text: `The description does not clearly state the value "${value}" for ${fact}. Clarify this condition in words.`, options: [] } };
  }
  if (!confirmed && (op in comparisonOps || dateOps.has(op)) && /\d/.test(value) && ![...value.matchAll(/\d+/g)].every(([number]) => description.includes(number))) {
    return { question: { kind: 'grounding', index, condition, text: `The description does not clearly state the comparison for ${fact}. Clarify it in words.`, options: [] } };
  }
  if (!confirmed && stated !== null && tested !== null && stated !== tested) {
    return { question: { kind: 'polarity', index, condition, text: `The description reads as ${fact} being ${stated}, but the AI wrote ${fact} ${op}${value ? ` ${value}` : ''}. Which do you mean?`, options: ['isTrue', 'isFalse'] } };
  }
  return { condition };
}

/**
 * Validates the model's rule for a description. Conditions that check out are kept; everything else becomes a
 * question. The rule can be added only when there are no open questions.
 */
export function validateDescribed(output, { description, facts, issueTypes, confirmed = {} }) {
  const factsByPath = new Map(facts.map((f) => [f.fact, f]));
  const rawConditions = Array.isArray(output?.conditions) ? output.conditions : [];
  const checked = rawConditions.map((c, i) => checkCondition(c, i, factsByPath, facts, description));
  const conditions = checked.filter((x) => x.condition).map((x) => x.condition);
  const questions = checked.filter((x) => x.question).map((x) => x.question);
  (Array.isArray(output?.questions) ? output.questions : []).forEach((q, modelIndex) => {
    const options = (Array.isArray(q?.options) ? q.options : []).map(String).filter((o) => factsByPath.has(o)).slice(0, maxCandidates);
    if (q?.text) questions.push({ kind: 'fact', index: null, modelIndex, condition: { fact: '', op: 'equals', value: '' }, text: String(q.text).slice(0, 300), options });
  });
  if (!conditions.length && !questions.length) questions.push({ kind: 'fact', index: null, condition: { fact: '', op: 'equals', value: '' }, text: 'No condition could be read from the description. Which field should the rule test?', options: [] });
  const reply = String(output?.reply ?? '').slice(0, maxReplyChars);
  for (const p of [...reply.matchAll(/\{([^}]+)\}/g)].map((m) => m[1].trim()).filter((p) => !factsByPath.has(p))) {
    questions.push({ kind: 'placeholder', index: null, placeholder: p, text: `The reply uses {${p}}, which is not a known field. Which field do you mean?`, options: candidatesFor(p, facts) });
  }
  const notes = [];
  let team = String(output?.team ?? '').trim();
  if (!confirmed.team && team && teams.includes(team) && !mentions(description, team)) {
    notes.push(`The AI picked the team "${team}", but the description does not name one, so you are asked instead.`);
    team = '';
  }
  if (!teams.includes(team)) questions.push({ kind: 'team', index: null, text: team ? `"${team}" is not a known team. Which team?` : 'Which team should get these tickets?', options: teams });
  let issueType = String(output?.issueType ?? 'any').trim() || 'any';
  if (!confirmed.issueType && issueType !== 'any' && issueTypes.includes(issueType) && !mentions(description, issueType)) {
    notes.push(`The AI picked the issue type "${issueType}", which the description does not name; the rule applies to any issue type. State the issue type in your description if it matters.`);
    issueType = 'any';
  }
  if (issueType !== 'any' && !issueTypes.includes(issueType)) {
    questions.push({ kind: 'issueType', index: null, text: `"${issueType}" is not a known issue type. Which one?`, options: ['any', ...issueTypes] });
    issueType = 'any';
  }
  const name = String(output?.name ?? '').trim().slice(0, maxNameChars) || description.slice(0, 60);
  return { rule: { name, description, issueType, conditions, team: teams.includes(team) ? team : '', reply, enabled: true }, questions, notes };
}

/**
 * The model's answer reduced to plain strings, kept by the browser so the owner's answers can be re-checked.
 * Only the owner's answers (sent back by the browser) may mark a condition confirmed; the model's own output never can.
 */
export function plainOutput(output, { keepConfirmed = false } = {}) {
  const str = (x, max = 300) => String(x ?? '').slice(0, max);
  const list = (x) => (Array.isArray(x) ? x : []);
  return {
    name: str(output?.name, maxNameChars), issueType: str(output?.issueType), team: str(output?.team), reply: str(output?.reply, maxReplyChars),
    conditions: list(output?.conditions).slice(0, 20).map((c) => ({ fact: str(c?.fact), op: str(c?.op), value: str(c?.value), ...(keepConfirmed && c?.confirmed === true ? { confirmed: true } : {}) })),
    questions: list(output?.questions).slice(0, 10).map((q) => ({ text: str(q?.text), options: list(q?.options).slice(0, maxCandidates).map((o) => str(o)) })),
  };
}
