// AI rule suggestions: a local model (Ollama on 127.0.0.1 only) drafts rules from one API's response fields
// and the saved resolutions; code validates every draft before the owner sees it. Nothing is saved here.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { request } from 'node:http';
import { operators, comparisonOps, comparisonTarget } from './engine.mjs';
import { exampleOf } from './catalog.mjs';

export const teams = ['Zayed Authority customer service', 'Q-Mobility', 'TAMM / API technical team', 'Reply to the customer directly'];
export const defaultIssueTypes = ['View or download the document', 'Add or verify a vehicle', 'Renew permit'];
export const unaryOps = new Set(['isEmpty', 'isNotEmpty', 'isTrue', 'isFalse', 'exists', 'missing']);
const suggestModel = () => process.env.RULES_PORTAL_MODEL ?? 'qwen2.5:14b';
const suggestTimeoutMs = 240_000;
const maxResponseBytes = 2 * 1024 * 1024;
const maxFields = 120;
const maxResolutions = 30;
const maxResolutionChars = 400;
const maxSuggestions = 6;
const maxNameChars = 120;
const maxReplyChars = 1500;

/** The saved m74 source resolutions (read-only), or [] when the database is not there. */
export async function loadResolutions(root, file = process.env.RULES_PORTAL_RESOLUTIONS ?? join(root, '.local-data', 'source-resolutions.sqlite')) {
  if (!existsSync(file)) return [];
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(file, { readOnly: true });
    const rows = db.prepare('SELECT issue_type, when_text, check_text, outcome, text FROM source_resolutions WHERE active = 1 ORDER BY id LIMIT ?').all(maxResolutions);
    db.close();
    return rows.map((r) => ({ issueType: r.issue_type || '', when: r.when_text || '', check: r.check_text || '', outcome: r.outcome || '', text: String(r.text || '').slice(0, maxResolutionChars) }));
  } catch {
    return [];
  }
}

/** Fields as sent to the model: fact path, type and a masked example, whatever the browser sent. */
export function promptFields(fields) {
  return (Array.isArray(fields) ? fields : []).slice(0, maxFields)
    .filter((f) => f && typeof f.fact === 'string' && /^[\w.]+$/.test(f.fact))
    .map((f) => ({ fact: f.fact, type: String(f.type ?? 'text').slice(0, 10), example: exampleOf(f.fact, f.example ?? '') }));
}

export function buildPrompt({ api, fields, issueTypes, resolutions, seedRules }) {
  const library = resolutions.length
    ? resolutions.map((r, i) => `${i + 1}. [${r.issueType || 'any'}] when: ${r.when || '-'}; check: ${r.check || '-'}; outcome: ${r.outcome || '-'}; text: ${r.text}`).join('\n')
    : seedRules.map((r, i) => `${i + 1}. [${r.issueType}] ${r.name}: ${r.reply}`).join('\n');
  return [
    'You write triage rules for a parking-permit support desk. A rule matches a ticket when ALL its conditions hold on facts fetched from the APIs.',
    `The owner just called the API "${api.name}" (${api.endpoint}): ${api.description}`,
    'Facts available from this response (fact path, type, masked example):',
    ...fields.map((f) => `- ${f.fact} (${f.type}) e.g. ${f.example}`),
    `Issue types: ${issueTypes.join(' | ')} | any`,
    `Teams: ${teams.join(' | ')}`,
    `Operators: ${operators.join(', ')}. isEmpty, isNotEmpty, isTrue, isFalse, exists and missing take no value. dateBeforeToday and dateOnOrAfterToday take an optional day offset such as -90. oneOf takes a comma-separated list.`,
    'greaterThan (>), atLeast (>=), lessThan (<) and atMost (<=) compare numbers or dates. Their value is a number (e.g. 2), a date (YYYY-MM-DD), "today", "today + N" or "today - N" (days), or another fact path to compare two facts (e.g. request.permitEndDate lessThan request.permitStartDate). greaterThan and lessThan are strict.',
    'Saved resolutions (what the support team has done before):',
    library,
    'Example rules already in use:',
    JSON.stringify(seedRules.map(({ name, issueType, conditions, team, reply }) => ({ name, issueType, conditions, team, reply }))),
    `Suggest up to ${maxSuggestions} NEW useful rules that use the facts above (you may also use facts of the example rules). Use only fact paths listed above or in the examples, only the listed operators, issue types and teams.`,
    'The reply is the text for the support agent; it may include placeholders like {fact.path} using only listed facts.',
    'Answer with JSON only: {"rules":[{"name":"...","issueType":"...","conditions":[{"fact":"...","op":"...","value":"..."}],"team":"...","reply":"..."}]}',
  ].join('\n');
}

/** Sends the prompt to the local Ollama model and returns its parsed JSON. */
export function askModel(prompt, { port = Number(process.env.RULES_PORTAL_OLLAMA_PORT ?? 11434) } = {}) {
  const body = JSON.stringify({ model: suggestModel(), prompt, stream: false, format: 'json', options: { temperature: 0.2 } });
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path: '/api/generate', method: 'POST', agent: false, signal: AbortSignal.timeout(suggestTimeoutMs), headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        text += chunk;
        if (text.length > maxResponseBytes) req.destroy(new Error('model-response-too-large'));
      });
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error('model-error'));
        try {
          resolve(JSON.parse(JSON.parse(text).response));
        } catch {
          reject(new Error('model-invalid-json'));
        }
      });
    });
    req.on('error', (e) => reject(new Error(e.name === 'AbortError' || e.name === 'TimeoutError' ? 'model-timeout' : 'model-unreachable')));
    req.end(body);
  });
}

export const suggestErrorMessages = {
  'model-unreachable': 'The local model (Ollama on 127.0.0.1:11434) is not running. Start Ollama and try again.',
  'model-timeout': 'The local model took too long. Try again; the first call loads the model.',
  'model-error': 'The local model returned an error. Check that qwen2.5:14b is installed (ollama pull qwen2.5:14b).',
  'model-invalid-json': 'The local model did not answer in the expected format. Try again.',
  'model-response-too-large': 'The local model answered with too much text. Try again.',
};

function placeholders(reply) {
  return [...String(reply).matchAll(/\{([^}]+)\}/g)].map((m) => m[1].trim());
}

/** Checks one condition: the fact must be known and the op valid. Returns {condition} or {problem}. */
function checkCondition(c, knownFacts) {
  if (!c || typeof c !== 'object') return { problem: 'a condition was not an object' };
  const fact = String(c.fact ?? '').trim();
  const op = String(c.op ?? '').trim();
  if (!knownFacts.has(fact)) return { problem: `unknown fact "${fact}" (not in the catalog or this response)` };
  if (!operators.includes(op)) return { problem: `invalid operator "${op}" on ${fact}` };
  const value = unaryOps.has(op) ? '' : String(c.value ?? '').trim();
  if (op in comparisonOps) {
    const target = comparisonTarget(value, {});
    if (target?.missing && !knownFacts.has(target.fact)) return { problem: `${op} on ${fact} compares with unknown fact "${target.fact}"` };
    if (!target) return { problem: `${op} on ${fact} needs a number, a date, today ± N days or a fact path, not "${value}"` };
  }
  if (!unaryOps.has(op) && !value && !op.startsWith('date')) return { problem: `operator ${op} on ${fact} needs a value` };
  return { condition: { fact, op, value } };
}

/**
 * Validates the model's suggestions. Invalid conditions are dropped and reported; a suggestion with no valid
 * condition left is dropped; unknown placeholders, teams or issue types flag it (it can't be added until edited).
 */
export function validateSuggestions(output, { knownFacts, issueTypes }) {
  const list = Array.isArray(output) ? output : Array.isArray(output?.rules) ? output.rules : [];
  const suggestions = [];
  const dropped = [];
  for (const raw of list.slice(0, maxSuggestions * 2)) {
    const name = String(raw?.name ?? '').trim().slice(0, maxNameChars) || 'Unnamed suggestion';
    const checked = (Array.isArray(raw?.conditions) ? raw.conditions : []).map((c) => checkCondition(c, knownFacts));
    const conditions = checked.filter((x) => x.condition).map((x) => x.condition);
    const problems = checked.filter((x) => x.problem).map((x) => `Dropped condition: ${x.problem}`);
    if (!conditions.length) {
      dropped.push({ name, reasons: problems.length ? problems : ['no conditions'] });
      continue;
    }
    const reply = String(raw?.reply ?? '').slice(0, maxReplyChars);
    const badPlaceholders = placeholders(reply).filter((p) => !knownFacts.has(p));
    if (badPlaceholders.length) problems.push(`Reply uses unknown placeholder(s): ${badPlaceholders.map((p) => `{${p}}`).join(', ')}`);
    const team = String(raw?.team ?? '').trim();
    if (!teams.includes(team)) problems.push(`Unknown team "${team}"`);
    const issueType = String(raw?.issueType ?? 'any').trim() || 'any';
    if (issueType !== 'any' && !issueTypes.includes(issueType)) problems.push(`Unknown issue type "${issueType}"`);
    const blocking = badPlaceholders.length > 0 || !teams.includes(team) || (issueType !== 'any' && !issueTypes.includes(issueType));
    suggestions.push({ rule: { name, issueType, conditions, team, reply, enabled: true }, problems, valid: !blocking });
    if (suggestions.length >= maxSuggestions) break;
  }
  return { suggestions, dropped };
}
