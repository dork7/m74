import { findApplicationIds, findEmiratesIds } from "./issue-text.ts";
import type { AgentCheck, AgentDefinition } from "./agent-definitions.ts";

const timezone = "Asia/Dubai";
const maxPermits = 3;
const maxDepth = 6;
const datePattern = /^(\d{4})[-/](\d{2})[-/](\d{2})$/;
const applicationPattern = /^[A-Z]{2,8}-[0-9]{6,12}$/;
const landingIdPattern = /^[A-Z0-9-]{3,32}$/;
const emiratesPattern = /^784[0-9]{12}$/;
const safeErrors = new Set(["not-configured", "auth-failed", "token-missing", "not-found", "timeout", "unreachable", "invalid-response", "upstream-error"]);

export interface PermitCheckResult {
  check: AgentCheck;
  outcome: "expired" | "active" | "editable" | "not_editable" | "unknown";
  answer: string;
  evidence: { source: string; field: string; value: string }[];
}

export interface PermitAgentResult {
  agentId: string;
  agent: string;
  status: "completed" | "needs_input" | "unavailable";
  answer: string;
  permits: Array<{ applicationId: string; checks: PermitCheckResult[] }>;
  checkedAt: string;
}

type Tamm = {
  landingPage(id: string): Promise<unknown>;
  permitRequest(id: string, attachments: boolean): Promise<unknown>;
};
type AgentInput = { issue: string; emiratesId?: string; applicationId?: string };

function field(value: unknown, name: string): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return Object.entries(value).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
}

function permitField(value: unknown, name: string, depth = 0): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value) || depth > maxDepth) return undefined;
  if (field(value, "success") === false) return undefined;
  const direct = field(value, name);
  if (direct !== undefined) return direct;
  for (const key of ["data", "result", "parkingPermit", "permit"]) {
    const child = field(value, key);
    const found = permitField(child, name, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

function permitSummaries(value: unknown) {
  const found: Array<{ applicationId: string; summary: unknown }> = [];
  const visit = (node: unknown, depth = 0) => {
    if (!node || typeof node !== "object" || depth > maxDepth || found.length >= maxPermits) return;
    if (Array.isArray(node)) return node.forEach((item) => visit(item, depth + 1));
    const id = field(node, "zhoApplicationId");
    if (typeof id === "string" && landingIdPattern.test(id.toUpperCase())) {
      if (!found.some((item) => item.applicationId === id.toUpperCase())) found.push({ applicationId: id.toUpperCase(), summary: node });
      return;
    }
    Object.values(node).forEach((item) => visit(item, depth + 1));
  };
  visit(value);
  return found;
}

export function parsePermitDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = datePattern.exec(value.trim());
  if (!match) return null;
  const [, year, month, day] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return date.getUTCFullYear() === Number(year) && date.getUTCMonth() + 1 === Number(month) && date.getUTCDate() === Number(day)
    ? `${year}-${month}-${day}` : null;
}

function dubaiDate(now: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const part = (name: string) => parts.find((item) => item.type === name)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function editableFlag(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (value === 1 || value === 0) return Boolean(value);
  if (typeof value === "string") {
    if (/^(true|yes|1)$/i.test(value.trim())) return true;
    if (/^(false|no|0)$/i.test(value.trim())) return false;
  }
  return null;
}

export function checkPermit(record: { summary: unknown; details: unknown }, checks: readonly AgentCheck[], today: string): PermitCheckResult[] {
  const value = (name: string) => permitField(record.details, name) ?? permitField(record.summary, name);
  return checks.map((check) => {
    if (check === "permitExpired") {
      const date = parsePermitDate(value("expiryDate"));
      if (!date) return { check, outcome: "unknown", answer: "The permit expiry date is missing or invalid.", evidence: [] };
      const expired = date < today;
      return { check, outcome: expired ? "expired" : "active", answer: expired
        ? `The parking permit expired on ${date}.` : `The parking permit is valid through ${date}.`,
      evidence: [{ source: "parking permit", field: "expiryDate", value: date }] };
    }
    const editable = editableFlag(value("isEditable"));
    if (editable === null) return { check, outcome: "unknown", answer: "The permit service did not say whether this permit is editable.", evidence: [] };
    return { check, outcome: editable ? "editable" : "not_editable", answer: editable
      ? "The permit service marks this permit as editable." : "The permit service marks this permit as not editable.",
    evidence: [{ source: "parking permit", field: "isEditable", value: String(editable) }] };
  });
}

function identifiers(input: AgentInput) {
  const explicitId = input.emiratesId?.replace(/[\s-]/g, "");
  const ids = explicitId ? [explicitId] : findEmiratesIds(input.issue);
  const explicitApplication = input.applicationId?.trim().toUpperCase();
  const applications = explicitApplication ? [explicitApplication] : findApplicationIds(input.issue);
  if (explicitId && !emiratesPattern.test(explicitId)) return { problem: "Enter a valid Emirates ID." };
  if (explicitApplication && !applicationPattern.test(explicitApplication)) return { problem: "Enter a valid permit application ID." };
  if (ids.length + applications.length > 1) return { problem: "Choose one Emirates ID or permit application for this check." };
  if (!ids.length && !applications.length) return { problem: "Add an Emirates ID or permit application ID to run this agent." };
  return { emiratesId: ids[0], applicationId: applications[0] };
}

export function createParkingPermitAgent(tamm: Tamm, now: () => Date = () => new Date()) {
  async function run(agent: Pick<AgentDefinition, "id" | "name" | "checks">, input: AgentInput): Promise<PermitAgentResult> {
    const base = { agentId: agent.id, agent: agent.name, checkedAt: now().toISOString() };
    const picked = identifiers(input);
    if ("problem" in picked) return { ...base, status: "needs_input", answer: picked.problem!, permits: [] };
    try {
      const summaries = picked.applicationId
        ? [{ applicationId: picked.applicationId, summary: null }]
        : permitSummaries(await tamm.landingPage(picked.emiratesId!));
      if (!summaries.length) return { ...base, status: "completed", answer: "No parking permits were found.", permits: [] };
      const today = dubaiDate(now());
      const permits = await Promise.all(summaries.map(async ({ applicationId, summary }) => {
        try {
          const details = await tamm.permitRequest(applicationId, false);
          return { applicationId, checks: checkPermit({ summary, details }, agent.checks, today), failed: false };
        } catch {
          return { applicationId, checks: agent.checks.map((check) => ({ check, outcome: "unknown" as const,
            answer: "Permit details are unavailable for this check.", evidence: [] })), failed: true };
        }
      }));
      return { ...base, status: permits.every((permit) => permit.failed) ? "unavailable" : "completed",
        answer: permits.map((permit) => `${permit.applicationId}: ${permit.checks.map((check) => check.answer).join(" ")}`).join("\n"),
        permits: permits.map(({ applicationId, checks }) => ({ applicationId, checks })) };
    } catch (error) {
      const supplied = error && typeof error === "object" && "code" in error ? error.code : null;
      const code = typeof supplied === "string" && safeErrors.has(supplied) ? supplied : "upstream-error";
      if (code === "not-found") return { ...base, status: "completed", answer: "No parking permits were found.", permits: [] };
      return { ...base, status: "unavailable", answer: `The parking permit service is unavailable (${code}).`, permits: [] };
    }
  }
  return { run };
}
