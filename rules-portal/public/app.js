// Rules portal UI: plain DOM, no build step. Talks to the rules portal server (rules-portal/server.mjs).
// All text from the server is written with textContent, never innerHTML.

const teams = [
  "Zayed Authority customer service",
  "Q-Mobility",
  "TAMM / API technical team",
  "Reply to the customer directly",
];
const defaultIssueTypes = ["any", "View or download the document", "Add or verify a vehicle", "Renew permit"];
// value: "yes" = required, "optional" = optional day offset, "no" = no value. sym is shown in the picker and summaries.
const compareHint = "number, date, today + 30, or a fact";
const ops = [
  { op: "equals", sym: "=", label: "equals", value: "yes" },
  { op: "notEquals", sym: "!=", label: "does not equal", value: "yes" },
  { op: "greaterThan", sym: ">", label: "greater than", value: "yes", hint: compareHint, compare: true },
  { op: "atLeast", sym: ">=", label: "at least", value: "yes", hint: compareHint, compare: true },
  { op: "lessThan", sym: "<", label: "less than", value: "yes", hint: compareHint, compare: true },
  { op: "atMost", sym: "<=", label: "at most", value: "yes", hint: compareHint, compare: true },
  { op: "oneOf", sym: "∈", label: "is one of", value: "yes", hint: "comma-separated" },
  { op: "contains", sym: "∋", label: "contains", value: "yes" },
  { op: "isEmpty", sym: "∅", label: "is empty", value: "no" },
  { op: "isNotEmpty", sym: "≠∅", label: "is not empty", value: "no" },
  { op: "isTrue", sym: "✓", label: "is true", value: "no" },
  { op: "isFalse", sym: "✗", label: "is false", value: "no" },
  { op: "dateBeforeToday", sym: "<", label: "date before today", value: "optional", hint: "day offset, e.g. -90" },
  { op: "dateOnOrAfterToday", sym: ">=", label: "date on/after today", value: "optional", hint: "day offset, e.g. -90" },
  { op: "exists", sym: "∃", label: "exists", value: "no" },
  { op: "missing", sym: "∄", label: "is missing", value: "no" },
];
const opByName = new Map(ops.map((o) => [o.op, o]));
const opText = (op) => {
  const o = opByName.get(op);
  return o ? `${o.sym} ${o.label}` : op;
};
/** One condition in words with its symbol, e.g. "permit.expiryDate > greater than today + 30". */
const condText = (c, withFact = true) => `${withFact ? `${c.fact} ` : ""}${opText(c.op)}${c.value !== undefined && c.value !== null && c.value !== "" ? ` ${c.value}` : ""}`;
const lookupStatusLabels = { ok: "ok", "not-found": "not found", failed: "failed", running: "calling…" };
const ruleStatusLabels = { matched: "matched", "not-matched": "not matched", "could-not-check": "could not check" };
const permitNotActiveText =
  "TAMM only lists active permits, so this permit is not active yet (or no longer); until it is active its document cannot be shown or downloaded.";
const copiedResetMs = 1500;
const highlightMs = 1600;
const deleteConfirmMs = 3000;

const state = { catalog: [], rules: [], selectedId: null, draft: null, apis: [], apiSel: null, apiInputs: {}, run: null, suggestions: [], dropped: [], suggestStatus: "", ruleFilter: "", described: [] };
let runCounter = 0;

/* ---------- DOM helpers ---------- */

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") el.className = value;
    else if (key === "text") el.textContent = value;
    else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key === "value" || (key in el && typeof value !== "string")) el[key] = value;
    else el.setAttribute(key, value === true ? "" : value);
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const $ = (sel) => document.querySelector(sel);
const badge = (text, kind) => h("span", { class: `badge ${kind}`, text });
const show = (value) => (value === undefined ? "—" : value === null ? "null" : value === "" ? '""' : String(value));

/* ---------- API ---------- */

function unwrap(json) {
  return json && typeof json === "object" && "success" in json && "data" in json ? json.data : json;
}

async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error("The rules portal server can't be reached. Is npm run rules-portal running?");
  }
  const json = await res.json().catch(() => null);
  if (!res.ok || json?.success === false) throw new Error(json?.error || `Request failed (HTTP ${res.status}).`);
  return unwrap(json);
}

/** Runs /api/check or /api/rules/test, streaming NDJSON events when the server supports it. */
async function runCheck(path, body, onEvent) {
  let res;
  try {
    res = await fetch(`${path}?stream=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error("The rules portal server can't be reached. Is npm run rules-portal running?");
  }
  const type = res.headers.get("content-type") || "";
  if (!res.ok || !type.includes("ndjson")) {
    const json = await res.json().catch(() => null);
    if (!res.ok || json?.success === false) throw new Error(json?.error || `Check failed (HTTP ${res.status}).`);
    return unwrap(json);
  }
  return readStream(res, onEvent);
}

async function readStream(res, onEvent) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const acc = { lookups: [], skipped: [] };
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
    const lines = buffer.split("\n");
    buffer = done ? "" : lines.pop();
    for (const line of lines) if (line.trim()) applyEvent(acc, JSON.parse(line), onEvent);
    if (done) break;
  }
  if (acc.error) throw new Error(acc.error);
  return acc;
}

/** Merges one stream event into the accumulated check result. */
function applyEvent(acc, event, onEvent) {
  const type = event.type || event.event;
  if (type === "lookup-start" || type === "lookup-end") {
    const lookup = event.lookup || event;
    const key = lookupKey(lookup, acc.lookups.length);
    const index = acc.lookups.findIndex((l, i) => lookupKey(l, i) === key);
    const next = { ...lookup, status: type === "lookup-start" ? "running" : lookup.status };
    if (index >= 0) acc.lookups[index] = { ...acc.lookups[index], ...next };
    else acc.lookups.push(next);
  } else if (type === "error") {
    acc.error = event.error || "The check failed.";
  } else if (type === "complete") {
    Object.assign(acc, event.result || {});
  } else {
    const { type: _t, event: _e, ...rest } = event;
    Object.assign(acc, rest);
  }
  onEvent?.(acc);
}

function lookupKey(lookup, index) {
  return lookup.id ?? `${lookup.name}|${JSON.stringify(lookup.input ?? index)}`;
}

/* ---------- facts and sources ---------- */

function factEntries(check) {
  const facts = check.facts || {};
  return Object.entries(facts).map(([path, raw]) => {
    const wrapped = raw && typeof raw === "object" && "value" in raw && ("source" in raw || "lookup" in raw);
    return {
      path,
      value: wrapped ? raw.value : raw,
      source: wrapped ? raw.source ?? raw.lookup : sourceName(check.factSources?.[path] ?? check.sources?.[path]),
    };
  });
}

function sourceName(entry) {
  return entry && typeof entry === "object" ? entry.source ?? entry.name : entry;
}

function factValue(check, path) {
  return factEntries(check).find((f) => f.path === path)?.value;
}

function factSource(check, path) {
  return factEntries(check).find((f) => f.path === path)?.source;
}

function findLookupIndex(check, source) {
  if (source === undefined || source === null) return -1;
  return (check.lookups || []).findIndex((l, i) => l.id === source || l.name === source || lookupKey(l, i) === source);
}

/** A small link that jumps to the API call a fact came from. */
function sourceLink(check, source, runId) {
  if (!source) return h("span", { class: "muted", text: "—" });
  const index = findLookupIndex(check, source);
  if (index < 0) return h("span", { class: "src", text: String(source) });
  const lookup = check.lookups[index];
  return h("a", {
    class: "src",
    href: `#call-${runId}-${index}`,
    text: `${lookup.name}`,
    title: `${lookup.endpoint || ""} — open this call`,
    onclick: (e) => {
      e.preventDefault();
      focusCall(runId, index);
    },
  });
}

function focusCall(runId, index) {
  const row = document.getElementById(`call-${runId}-${index}`);
  if (!row) return;
  const details = row.querySelector("details");
  if (details) details.open = true;
  row.scrollIntoView({ behavior: "smooth", block: "center" });
  row.classList.add("flash");
  setTimeout(() => row.classList.remove("flash"), highlightMs);
}

/* ---------- Check tab ---------- */

function setupCheckTab() {
  const form = $("#check-form");
  const ticket = $("#ticket");
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    checkTicket();
  });
  ticket.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) checkTicket();
  });
}

async function checkTicket() {
  const ticket = $("#ticket").value.trim();
  const out = $("#check-out");
  const status = $("#check-status");
  if (!ticket) {
    status.textContent = "Paste a ticket first.";
    return;
  }
  const button = $("#check-btn");
  button.disabled = true;
  status.textContent = "Checking…";
  const started = performance.now();
  const runId = ++runCounter;
  out.replaceChildren(renderLive({ lookups: [] }, runId));
  try {
    const check = await runCheck("/api/check", { ticket }, (partial) => out.replaceChildren(renderLive(partial, runId)));
    out.replaceChildren(renderCheck(check, runId));
    status.textContent = `Done in ${Math.round(performance.now() - started)} ms.`;
  } catch (err) {
    out.replaceChildren(h("div", { class: "card error", text: err.message }));
    status.textContent = "";
  } finally {
    button.disabled = false;
  }
}

function renderLive(check, runId) {
  return h("div", { class: "results" }, renderCalls(check, runId, { live: true }));
}

function renderCheck(check, runId) {
  return h(
    "div",
    { class: "results" },
    renderVerdict(check),
    renderPermitNotActive(check, runId),
    renderRead(check),
    renderCalls(check, runId, { live: false }),
    renderRuleResults(check, runId),
    renderFacts(check, runId),
  );
}

function renderVerdict(check) {
  const match = check.match;
  const unknown = (check.results || []).filter((r) => r.status === "could-not-check");
  if (!match) {
    return h(
      "div",
      { class: "card verdict none" },
      h("h2", { text: "No rule matched" }),
      h("p", {
        text: unknown.length
          ? `${unknown.length} rule(s) could not be checked because a lookup failed or a fact is missing. See below.`
          : "None of the enabled rules matched this ticket. Consider the TAMM / API technical team.",
      }),
    );
  }
  const rule = (check.results || []).find((r) => r.ruleId === match.ruleId);
  return h(
    "div",
    { class: "card verdict ok" },
    h("div", { class: "row between" }, h("h2", { text: `Assign to: ${match.team}` }), copyButton(match.reply)),
    h("p", { class: "muted", text: `Matched rule: ${rule?.name || match.name || match.ruleId}` }),
    h("blockquote", { class: "reply", text: match.reply }),
  );
}

function copyButton(text) {
  const button = h("button", {
    class: "small",
    text: "Copy reply",
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(text);
        button.textContent = "Copied";
      } catch {
        button.textContent = "Copy failed";
      }
      setTimeout(() => (button.textContent = "Copy reply"), copiedResetMs);
    },
  });
  return button;
}

function renderPermitNotActive(check, runId) {
  const active = factValue(check, "permit.inActiveList");
  if (active !== false && active !== "false") return null;
  const appNo = factValue(check, "request.applicationNumber") ?? check.read?.identifiers?.applicationId;
  const service = factValue(check, "request.serviceNameEn");
  const lists = (check.lookups || [])
    .map((l, i) => ({ l, i }))
    .filter(({ l }) => /permit list|landing/i.test(`${l.name} ${l.endpoint}`));
  return h(
    "div",
    { class: "card notice" },
    h("h2", { text: "Permit not active" }),
    h("p", {
      text: `Application ${show(Array.isArray(appNo) ? appNo[0] : appNo)}${service ? ` (${service})` : ""} exists as a permit request, but it is not in the active permit list of the requester or the beneficiary.`,
    }),
    h("p", { text: permitNotActiveText }),
    lists.length
      ? h(
          "ul",
          { class: "checked" },
          lists.map(({ l, i }) =>
            h("li", {}, sourceLink(check, l.id ?? l.name, runId), ` — ${lookupStatusLabels[l.status] || l.status}`, l.count !== undefined ? `, ${l.count} permit(s)` : ""),
          ),
        )
      : null,
  );
}

function renderRead(check) {
  const read = check.read || {};
  const ids = Object.entries(read.identifiers || {}).filter(([, v]) => v !== null && v !== undefined && !(Array.isArray(v) && !v.length));
  return h(
    "div",
    { class: "card" },
    h("h3", { text: "What was read" }),
    h(
      "dl",
      { class: "kv" },
      h("dt", { text: "Issue type" }),
      h("dd", {}, read.issueType || "—", read.issueTypeSource ? h("span", { class: "muted", text: ` (${read.issueTypeSource})` }) : null),
      ids.flatMap(([k, v]) => [h("dt", { text: k }), h("dd", { text: Array.isArray(v) ? v.map(idText).join(", ") : idText(v) })]),
    ),
  );
}

function idText(v) {
  return v && typeof v === "object" ? Object.entries(v).map(([k, x]) => `${k}=${x}`).join(" ") : String(v);
}

function lookupResultCell(l) {
  const kind = l.status === "ok" ? "ok" : l.status === "failed" ? "bad" : l.status === "running" ? "run" : "warn";
  const extra = [
    l.httpStatus !== undefined && l.httpStatus !== null ? `HTTP ${l.httpStatus}` : null,
    l.success !== undefined && l.success !== null ? `success ${l.success}` : null,
    l.errorCode !== undefined && l.errorCode !== null && l.errorCode !== "" ? `code ${l.errorCode}` : null,
  ].filter(Boolean);
  return h("td", {}, l.status === "running" ? h("span", { class: "spinner" }) : null, badge(lookupStatusLabels[l.status] || l.status, kind), extra.length ? h("div", { class: "muted small", text: extra.join(" · ") }) : null);
}

function renderCalls(check, runId, { live }) {
  const lookups = check.lookups || [];
  const skipped = check.skipped || [];
  const rows = lookups.map((l, i) =>
    h(
      "tr",
      { id: `call-${runId}-${i}`, class: l.status === "running" ? "running" : "" },
      h("td", { class: "num", text: String(i + 1) }),
      h("td", {}, h("strong", { text: l.name }), h("div", { class: "mono small muted", text: l.endpoint || "" })),
      h("td", { class: "small", text: l.reason || "" }),
      h("td", { class: "mono small", text: inputText(l.input) }),
      lookupResultCell(l),
      h("td", { class: "num", text: l.ms !== undefined && l.ms !== null ? `${l.ms} ms` : "" }),
      h("td", {}, l.response !== undefined ? h("details", {}, h("summary", { text: "response" }), h("pre", { text: pretty(l.response) })) : null),
    ),
  );
  return h(
    "div",
    { class: "card" },
    h("h3", {}, live ? "Calling APIs…" : "API calls", " ", h("span", { class: "muted small", text: `${lookups.length} call(s)` })),
    lookups.length
      ? h("table", { class: "grid calls" }, h("thead", {}, h("tr", {}, ["#", "API", "Why", "Input", "Result", "Time", ""].map((t) => h("th", { text: t })))), h("tbody", {}, rows))
      : h("p", { class: "muted", text: live ? "Reading the ticket…" : "No API was called." }),
    skipped.length
      ? h("div", { class: "skipped" }, h("h4", { text: "Not called" }), h("ul", {}, skipped.map((s) => h("li", {}, h("strong", { text: s.name }), ` — ${s.reason}`))))
      : null,
  );
}

function inputText(input) {
  if (input === undefined || input === null) return "";
  return typeof input === "object" ? idText(input) : String(input);
}

function pretty(value) {
  if (typeof value === "string") {
    try {
      return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      return value;
    }
  }
  return JSON.stringify(value, null, 2);
}

function renderRuleResults(check, runId, title = "Rules") {
  const results = check.results || [];
  return h(
    "div",
    { class: "card" },
    h("h3", { text: title }),
    results.length ? results.map((r) => renderRuleResult(check, r, runId)) : h("p", { class: "muted", text: "No rules were evaluated." }),
  );
}

function renderRuleResult(check, r, runId) {
  const kind = r.status === "matched" ? "ok" : r.status === "could-not-check" ? "warn" : "muted";
  const isMatch = check.match?.ruleId === r.ruleId;
  return h(
    "details",
    { class: `rule-result ${r.status}`, open: isMatch || r.status === "could-not-check" },
    h("summary", {}, badge(ruleStatusLabels[r.status] || r.status, kind), " ", h("strong", { text: r.name || r.ruleId }), r.reason ? h("span", { class: "muted small", text: ` — ${r.reason}` }) : null, isMatch ? badge("used", "ok") : null),
    conditionsTable(check, r.conditions || [], runId),
  );
}

function conditionsTable(check, conditions, runId) {
  if (!conditions.length) return h("p", { class: "muted", text: "No conditions." });
  return h(
    "table",
    { class: "grid conds" },
    h("thead", {}, h("tr", {}, ["", "Fact", "Test", "Actual value", "From"].map((t) => h("th", { text: t })))),
    h(
      "tbody",
      {},
      conditions.map((c) => {
        const pass = c.pass === true ? ["✓", "pass"] : c.pass === false ? ["✗", "fail"] : ["?", "unknown"];
        return h(
          "tr",
          { class: pass[1] },
          h("td", { class: `mark ${pass[1]}`, text: pass[0], title: pass[1] }),
          h("td", { class: "mono", text: c.fact }),
          h("td", { text: condText(c, false) }),
          h("td", { class: "mono" }, show(c.actual), c.target !== undefined && c.target !== null ? h("span", { class: "muted", text: ` vs ${c.target}${c.targetFact ? "" : c.value !== c.target ? ` (${c.value})` : ""}` }) : null, c.targetFact ? h("span", { class: "small" }, " ", h("code", { class: "fact-path", text: c.targetFact }), c.targetSource ? [" ", sourceLink(check, c.targetSource, runId)] : null) : null),
          h("td", {}, sourceLink(check, c.source ?? factSource(check, c.fact), runId)),
        );
      }),
    ),
  );
}

function renderFacts(check, runId) {
  const facts = factEntries(check);
  const tbody = h("tbody");
  const draw = (q) => {
    const needle = q.trim().toLowerCase();
    tbody.replaceChildren(
      ...facts
        .filter((f) => !needle || f.path.toLowerCase().includes(needle) || String(f.value).toLowerCase().includes(needle))
        .map((f) => h("tr", {}, h("td", { class: "mono", text: f.path }), h("td", { class: "mono", text: show(f.value) }), h("td", {}, sourceLink(check, f.source, runId)))),
    );
  };
  draw("");
  return h(
    "details",
    { class: "card facts" },
    h("summary", {}, h("h3", { class: "inline", text: `Facts (${facts.length})` })),
    h("input", { type: "search", placeholder: "Filter facts by name or value", oninput: (e) => draw(e.target.value) }),
    h("table", { class: "grid" }, h("thead", {}, h("tr", {}, ["Fact", "Value", "From"].map((t) => h("th", { text: t })))), tbody),
  );
}

/* ---------- Rules tab ---------- */

async function loadRules() {
  const data = await api("GET", "/api/rules");
  state.rules = [...(data.rules || data || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  renderRuleList();
  refreshIssueTypes();
}

async function loadCatalog() {
  try {
    const data = await api("GET", "/api/facts/catalog");
    state.catalog = Array.isArray(data) ? data : data.catalog || data.facts || [];
  } catch {
    state.catalog = [];
  }
  fillCompareOptions();
  $("#fact-options").replaceChildren(...state.catalog.map((f) => h("option", { value: f.fact, label: f.label ? `${f.label}${hasExample(f) ? ` — e.g. ${f.example}` : ""}` : undefined })));
}

const todayOptions = ["today", "today + 30", "today - 30", "today + 90", "today - 90"];

function fillCompareOptions() {
  $("#compare-options").replaceChildren(...todayOptions.map((t) => h("option", { value: t, label: "date relative to today" })), ...state.catalog.map((f) => h("option", { value: f.fact, label: `compare with this fact${hasExample(f) ? ` — e.g. ${f.example}` : ""}` })));
}

function hasExample(entry) {
  return entry.example !== undefined && entry.example !== null && entry.example !== "";
}

function refreshIssueTypes() {
  const types = [...new Set([...defaultIssueTypes, ...state.rules.map((r) => r.issueType).filter(Boolean)])];
  $("#issue-type-options").replaceChildren(...types.map((t) => h("option", { value: t })));
}

function renderRuleList() {
  const list = $("#rule-list");
  const shown = state.rules.map((rule, i) => ({ rule, i })).filter(({ rule }) => !state.ruleFilter || apisOfRule(rule).includes(state.ruleFilter));
  list.replaceChildren(
    ...shown.map(({ rule, i }) =>
      h(
        "li",
        { class: `${rule.id === state.selectedId ? "selected" : ""} ${rule.enabled === false ? "disabled" : ""}` },
        h("span", { class: "order", text: String(i + 1) }),
        h("label", { class: "toggle", title: rule.enabled === false ? "Disabled" : "Enabled" }, h("input", { type: "checkbox", checked: rule.enabled !== false, onchange: (e) => toggleRule(rule, e.target.checked) })),
        h("button", { class: "rule-pick", onclick: () => selectRule(rule.id) }, h("strong", { text: rule.name || "(unnamed)" }), rule.description ? h("span", { class: "rule-desc", text: `“${rule.description}”` }) : null, h("span", { class: "muted small", text: `${rule.issueType || "any"} → ${rule.team || "?"}` }), h("span", { class: "rule-summary mono", text: (rule.conditions || []).map((c) => condText(c)).join(" · ") }), h("span", { class: "api-chips" }, apisOfRule(rule).map((id) => h("span", { class: "api-chip", text: apiName(id) })))),
        h("span", { class: "moves" }, h("button", { class: "icon", text: "↑", title: "Move up", disabled: i === 0, onclick: () => moveRule(i, -1) }), h("button", { class: "icon", text: "↓", title: "Move down", disabled: i === state.rules.length - 1, onclick: () => moveRule(i, 1) })),
      ),
    ),
  );
  if (!shown.length) list.replaceChildren(h("li", { class: "muted", text: state.rules.length ? "No rule uses this API." : "No rules yet." }));
}

async function toggleRule(rule, enabled) {
  try {
    await api("POST", "/api/rules", { rule: { ...rule, enabled } });
    await loadRules();
    if (state.draft?.id === rule.id) {
      state.draft = { ...state.draft, enabled };
      renderEditor();
    }
  } catch (err) {
    flashError(err.message);
  }
}

async function moveRule(index, delta) {
  const ids = state.rules.map((r) => r.id);
  const [id] = ids.splice(index, 1);
  ids.splice(index + delta, 0, id);
  try {
    await api("POST", "/api/rules/order", { ids });
    await loadRules();
  } catch (err) {
    flashError(err.message);
  }
}

function flashError(message) {
  const el = h("div", { class: "toast", text: message });
  document.body.append(el);
  setTimeout(() => el.remove(), deleteConfirmMs);
}

function selectRule(id) {
  state.selectedId = id;
  const rule = state.rules.find((r) => r.id === id);
  state.draft = structuredClone(rule);
  renderRuleList();
  renderEditor();
}

function newRule() {
  state.selectedId = null;
  state.draft = { id: "", name: "", enabled: true, issueType: "any", conditions: [{ fact: "", op: "equals", value: "" }], team: teams[0], reply: "" };
  renderRuleList();
  renderEditor();
}

function renderEditor() {
  const pane = $("#editor-pane");
  const d = state.draft;
  if (!d) {
    pane.replaceChildren(h("div", { class: "card empty" }, h("p", { text: "Pick a rule on the left, or create a new one." })));
    return;
  }
  const reply = h("textarea", { rows: 4, value: d.reply || "", oninput: (e) => (d.reply = e.target.value) });
  const condBox = h("div", { class: "conds-edit" });
  const drawConds = () => condBox.replaceChildren(...d.conditions.map((c, i) => conditionRow(c, i, drawConds)));
  drawConds();
  pane.replaceChildren(
    h(
      "form",
      { class: "card editor", onsubmit: (e) => (e.preventDefault(), saveDraft()) },
      h("div", { class: "row between" }, h("h2", { text: d.id ? "Edit rule" : "New rule" }), h("span", {}, d.fromSuggestion ? badge("from AI suggestion", "ai") : null, d.fromDescription ? badge("from your description", "ai") : null, h("span", { class: "api-chips" }, apisOfRule(d).map((id) => h("span", { class: "api-chip", text: apiName(id) }))))),
      field("Name", h("input", { required: true, value: d.name || "", oninput: (e) => (d.name = e.target.value), placeholder: "e.g. Renewal too early" })),
      field("Description (plain words)", h("textarea", { rows: 2, class: "desc", value: d.description || "", oninput: (e) => (d.description = e.target.value), placeholder: "Optional: what this rule means, in plain words" })),
      h(
        "div",
        { class: "row two" },
        field("Issue type", h("input", { list: "issue-type-options", value: d.issueType || "any", oninput: (e) => (d.issueType = e.target.value) })),
        field("Team", h("select", { onchange: (e) => (d.team = e.target.value) }, teamOptions(d.team))),
        field("Enabled", h("input", { type: "checkbox", checked: d.enabled !== false, onchange: (e) => (d.enabled = e.target.checked) })),
      ),
      h("h3", {}, "Conditions ", h("span", { class: "muted small", text: "all must hold" })),
      condBox,
      h("button", { type: "button", class: "small", text: "+ Add condition", onclick: () => (d.conditions.push({ fact: "", op: "equals", value: "" }), drawConds()) }),
      h("h3", { text: "Reply" }),
      placeholderPicker(reply),
      reply,
      h(
        "div",
        { class: "row" },
        h("button", { type: "submit", class: "primary", text: "Save rule" }),
        d.id ? deleteButton(d.id) : null,
        h("span", { id: "save-status", class: "status", role: "status" }),
      ),
    ),
    testBox(),
  );
}

function field(label, control) {
  return h("label", { class: "field" }, h("span", { text: label }), control);
}

function teamOptions(current) {
  const list = teams.includes(current) || !current ? teams : [...teams, current];
  return list.map((t) => h("option", { value: t, text: t, selected: t === current }));
}

function conditionRow(c, i, redraw) {
  const d = state.draft;
  const meta = () => opByName.get(c.op) || { value: "yes" };
  const info = h("div", { class: "fact-info small" });
  const drawInfo = () => {
    const entry = state.catalog.find((f) => f.fact === c.fact);
    info.replaceChildren(
      !c.fact ? h("span", { class: "muted", text: "Pick a fact from the list" }) : entry ? h("span", {}, h("span", { text: entry.label || "" }), hasExample(entry) ? h("span", { class: "muted mono", text: ` e.g. ${show(entry.example)}` }) : null) : h("span", { class: "warn-text", text: "Not in the catalog (check the spelling)" }),
    );
  };
  drawInfo();
  const value = h("input", { class: "value", value: c.value ?? "", oninput: (e) => (c.value = e.target.value) });
  const syncValue = () => {
    const m = meta();
    value.disabled = m.value === "no";
    value.placeholder = m.value === "no" ? "no value" : m.hint || "value";
    if (m.compare) value.setAttribute("list", "compare-options");
    else value.removeAttribute("list");
    if (m.value === "no") (value.value = ""), (c.value = "");
  };
  syncValue();
  return h(
    "div",
    { class: "cond-row" },
    h("div", { class: "fact-col" }, h("input", { class: "mono", list: "fact-options", value: c.fact || "", placeholder: "fact, e.g. permit.isRenewable", oninput: (e) => ((c.fact = e.target.value.trim()), drawInfo()) }), info),
    h("select", { onchange: (e) => ((c.op = e.target.value), syncValue()) }, ops.map((o) => h("option", { value: o.op, text: opText(o.op), selected: o.op === c.op }))),
    value,
    h("button", { type: "button", class: "icon", text: "✕", title: "Remove condition", onclick: () => (d.conditions.splice(i, 1), redraw()) }),
  );
}

function placeholderPicker(textarea) {
  return h(
    "div",
    { class: "row" },
    h(
      "select",
      {
        class: "placeholder-pick",
        onchange: (e) => {
          if (!e.target.value) return;
          insertAtCursor(textarea, `{${e.target.value}}`);
          e.target.value = "";
        },
      },
      h("option", { value: "", text: "Insert a fact placeholder…" }),
      state.catalog.map((f) => h("option", { value: f.fact, text: `${f.fact}${f.label ? ` — ${f.label}` : ""}` })),
    ),
    h("span", { class: "hint", text: "Placeholders like {permit.expiryDate} are filled from the ticket's facts." }),
  );
}

function insertAtCursor(textarea, text) {
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? start;
  textarea.setRangeText(text, start, end, "end");
  textarea.dispatchEvent(new Event("input"));
  textarea.focus();
}

function deleteButton(id) {
  let armed = false;
  const button = h("button", {
    type: "button",
    class: "danger",
    text: "Delete",
    onclick: async () => {
      if (!armed) {
        armed = true;
        button.textContent = "Click again to delete";
        setTimeout(() => ((armed = false), (button.textContent = "Delete")), deleteConfirmMs);
        return;
      }
      try {
        await api("DELETE", `/api/rules/${encodeURIComponent(id)}`);
        state.draft = null;
        state.selectedId = null;
        await loadRules();
        renderEditor();
      } catch (err) {
        flashError(err.message);
      }
    },
  });
  return button;
}

function cleanDraft(d) {
  const { fromSuggestion: _ignored, fromDescription: _ignored2, ...rest } = d;
  return {
    ...rest,
    name: (d.name || "").trim(),
    description: (d.description || "").trim(),
    issueType: (d.issueType || "any").trim() || "any",
    conditions: d.conditions.filter((c) => c.fact).map((c) => ({ fact: c.fact, op: c.op, value: String(c.value ?? "") })),
  };
}

async function saveDraft() {
  const status = $("#save-status");
  const rule = cleanDraft(state.draft);
  if (!rule.name) return void (status.textContent = "Give the rule a name.");
  if (!rule.conditions.length) return void (status.textContent = "Add at least one condition.");
  if (!rule.id) delete rule.id;
  try {
    const saved = await api("POST", "/api/rules", { rule });
    const id = saved?.rule?.id ?? saved?.id ?? rule.id;
    await loadRules();
    if (id) selectRule(id);
    $("#save-status").textContent = "Saved.";
  } catch (err) {
    status.textContent = err.message;
  }
}

function testBox() {
  const ticket = h("textarea", { rows: 3, placeholder: "Paste a ticket, or just an application number" });
  const out = h("div");
  const button = h("button", { type: "button", class: "primary", text: "Test this rule" });
  button.addEventListener("click", async () => {
    if (!ticket.value.trim()) return void out.replaceChildren(h("p", { class: "muted", text: "Paste a ticket first." }));
    button.disabled = true;
    const runId = ++runCounter;
    out.replaceChildren(renderCalls({ lookups: [] }, runId, { live: true }));
    try {
      const check = await runCheck("/api/rules/test", { rule: cleanDraft(state.draft), ticket: ticket.value.trim() }, (p) => out.replaceChildren(renderCalls(p, runId, { live: true })));
      out.replaceChildren(renderTestResult(check, runId));
    } catch (err) {
      out.replaceChildren(h("div", { class: "card error", text: err.message }));
    } finally {
      button.disabled = false;
    }
  });
  return h("div", { class: "card test" }, h("h3", { text: "Test" }), ticket, h("div", { class: "row" }, button), out);
}

function renderTestResult(check, runId) {
  return h("div", { class: "results" }, renderVerdict(check), renderPermitNotActive(check, runId), renderRuleResults(check, runId, "This rule"), renderCalls(check, runId, { live: false }), renderFacts(check, runId));
}

/* ---------- Rules tab: APIs, response tree, AI suggestions ---------- */

const treeOpenDepth = 4;
const scrollOpts = { behavior: "smooth", block: "start" };

async function loadApis() {
  try {
    const data = await api("GET", "/api/apis");
    state.apis = data.apis || [];
  } catch (err) {
    state.apis = [];
    flashError(err.message);
  }
  renderApiList();
  renderRuleFilter();
}

/** Which APIs a rule's facts come from (by fact prefix, or by call name for lookup.<name>.status). */
function apisOfRule(rule) {
  const ids = (rule.conditions || []).map((c) => apiOfFact(c.fact)).filter(Boolean);
  return [...new Set(ids)];
}

function apiOfFact(fact) {
  const text = String(fact || "");
  const head = text.split(".")[0];
  const byPrefix = state.apis.find((a) => a.prefix === head);
  if (byPrefix) return byPrefix.id;
  if (head === "lookup") return state.apis.find((a) => text.slice(7).startsWith(a.name))?.id ?? null;
  return null;
}

const apiName = (id) => state.apis.find((a) => a.id === id)?.name ?? id;

function renderApiList() {
  $("#api-list").replaceChildren(
    ...state.apis.map((a) => {
      const facts = [...a.derived, ...a.facts.map((f) => f.fact).filter((f) => !a.derived.includes(f))];
      return h(
        "div",
        { class: `api-card ${state.apiSel === a.id ? "selected" : ""}`, "data-api": a.id, onclick: (e) => (e.target.closest("details") ? null : selectApi(a.id)) },
        h("div", { class: "row between" }, h("strong", { text: a.name }), state.apiSel === a.id ? badge("selected", "run") : null),
        h("div", { class: "mono small muted", text: a.endpoint }),
        h("p", { class: "small", text: a.description }),
        h("div", { class: "small" }, h("span", { class: "muted", text: "Input: " }), a.inputs.map((i) => i.label).join(", ")),
        h("details", { class: "small" }, h("summary", { text: `Facts it provides (${facts.length})` }), h("div", { class: "chips" }, facts.map((f) => h("code", { class: "chip", text: f })))),
      );
    }),
  );
}

function selectApi(id) {
  state.apiSel = id;
  renderApiList();
  renderRunForm();
}

function renderRunForm() {
  const a = state.apis.find((x) => x.id === state.apiSel);
  if (!a) return $("#api-run").replaceChildren();
  const values = (state.apiInputs[a.id] ??= {});
  const status = h("span", { class: "status", role: "status" });
  const button = h("button", { type: "submit", class: "primary", text: `Run ${a.name}` });
  $("#api-run").replaceChildren(
    h(
      "form",
      { class: "run-form", onsubmit: (e) => (e.preventDefault(), runSelectedApi(a, button, status)) },
      a.inputs.map((i) => field(i.label, h("input", { name: i.key, class: "mono", value: values[i.key] ?? "", placeholder: i.placeholder || "", required: !i.optional && true, oninput: (e) => (values[i.key] = e.target.value.trim()) }))),
      h("div", { class: "row" }, button, status),
    ),
  );
}

async function runSelectedApi(a, button, status) {
  button.disabled = true;
  status.textContent = "Calling…";
  const runId = ++runCounter;
  const started = performance.now();
  $("#api-result").replaceChildren(renderCalls({ lookups: [{ name: a.name, endpoint: a.endpoint, status: "running", reason: "entered on the Rules tab" }] }, runId, { live: true }));
  try {
    const run = await api("POST", "/api/apis/run", { api: a.id, input: state.apiInputs[a.id] });
    state.run = { ...run, runId };
    state.suggestions = [];
    state.described = [];
    status.textContent = `Done in ${Math.round(performance.now() - started)} ms.`;
    renderRunResult();
    await loadCatalog();
    await loadApis();
  } catch (err) {
    status.textContent = "";
    $("#api-result").replaceChildren(h("div", { class: "card error", text: err.message }));
  } finally {
    button.disabled = false;
  }
}

/** The run as a Check-style object, so the Check tab's tables and source links can render it. */
function runAsCheck(run) {
  return { lookups: run.calls, skipped: run.skipped, facts: run.facts, factSources: run.factSources };
}

function renderRunResult() {
  const run = state.run;
  if (!run) return $("#api-result").replaceChildren();
  const check = runAsCheck(run);
  $("#api-result").replaceChildren(
    renderCalls(check, run.runId, { live: false }),
    renderDescribePanel(),
    h(
      "div",
      { class: "explore-grid" },
      h(
        "div",
        { class: "card tree-card" },
        h("h3", {}, `${apiName(run.api)} response `, h("span", { class: "muted small", text: "click a field to add it as a condition" })),
        run.derived.length ? h("div", { class: "derived" }, h("h4", { text: "Facts worked out from the calls" }), run.derived.map((d) => leafButton({ key: d.fact.split(".").pop(), fact: d.fact, value: d.value, type: typeof d.value === "boolean" ? "boolean" : typeof d.value === "number" ? "number" : "text", masked: false }, check, d.source))) : null,
        run.tree ? renderTree(run.tree, 0, check) : h("p", { class: "muted", text: "No response." }),
      ),
      renderSuggestPanel(),
    ),
  );
}

function renderTree(node, depth, check) {
  if (!node.children) return leafButton(node, check);
  const label = h("span", {}, h("span", { class: "tkey", text: node.key }), h("span", { class: "muted small", text: node.type === "array" ? ` [${node.children.length}]` : "" }), node.fact && depth > 0 ? h("code", { class: "fact-path", text: node.fact }) : null);
  return h("details", { class: "tnode", open: depth < treeOpenDepth }, h("summary", {}, label), h("div", { class: "tkids" }, node.children.map((c) => renderTree(c, depth + 1, check))));
}

function leafButton(node, check, source) {
  const value = h("span", { class: `tval ${node.masked ? "masked" : ""}`, text: show(node.value) });
  if (!node.fact) return h("div", { class: "tleaf nofact", title: "This field does not feed a rule fact" }, h("span", { class: "tkey", text: node.key }), value);
  return h(
    "button",
    { type: "button", class: "tleaf", "data-fact": node.fact, title: `Add ${node.fact} as a condition`, onclick: () => addFieldCondition(node) },
    h("span", { class: "tkey", text: node.key }),
    value,
    h("code", { class: "fact-path", text: node.fact }),
    source ? h("span", { class: "muted small", text: ` from ${source}` }) : null,
    h("span", { class: "plus", text: "+" }),
  );
}

function normalizeDateText(value) {
  const s = String(value ?? "");
  let m = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/.exec(s);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(s);
  return m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : null;
}

/** A sensible first condition for a clicked field, from its type and value. */
function defaultCondition(node) {
  const { fact, value, type, masked } = node;
  if (masked) return { fact, op: "isNotEmpty", value: "" };
  if (type === "empty" || value === null || value === "") return { fact, op: "isEmpty", value: "" };
  if (type === "boolean") return { fact, op: value === true || value === "true" ? "isTrue" : "isFalse", value: "" };
  const date = type === "date" ? normalizeDateText(value) : null;
  if (date) return { fact, op: date >= new Date().toISOString().slice(0, 10) ? "dateOnOrAfterToday" : "dateBeforeToday", value: "" };
  return { fact, op: "equals", value: String(value) };
}

function addFieldCondition(node) {
  if (!state.draft) newRule();
  const d = state.draft;
  d.conditions = d.conditions.filter((c) => c.fact);
  d.conditions.push(defaultCondition(node));
  renderEditor();
  notify(`Added ${node.fact} to ${d.name ? `"${d.name}"` : "the new rule"} (${d.conditions.length} condition${d.conditions.length > 1 ? "s" : ""}).`);
}

function notify(message) {
  const el = h("div", { class: "toast info", text: message });
  document.body.append(el);
  setTimeout(() => el.remove(), deleteConfirmMs);
}

/* ----- AI suggestions ----- */

function suggestFields(run) {
  return Object.entries(run.facts)
    .filter(([fact]) => !fact.startsWith("lookup."))
    .map(([fact, value]) => ({ fact, type: value === null || value === "" ? "empty" : typeof value === "boolean" ? "boolean" : typeof value === "number" ? "number" : normalizeDateText(value) ? "date" : "text", example: value }));
}

function renderSuggestPanel() {
  const status = h("span", { class: "status", role: "status", text: state.suggestStatus || "" });
  const button = h("button", { type: "button", class: "primary", text: "Suggest rules", onclick: () => suggestRules(button, status) });
  return h(
    "div",
    { class: "card suggest-card", id: "suggest-panel" },
    h("div", { class: "row between" }, h("h3", { text: "AI suggestions" }), button),
    h("p", { class: "hint small", text: "The local model (qwen2.5:14b on this machine) reads this response's field names, types and masked examples, the issue types, the teams and the saved resolutions. Every suggestion is checked by code, and nothing becomes a rule until you press Add." }),
    status,
    state.dropped?.length ? h("details", { class: "small" }, h("summary", { text: `${state.dropped.length} suggestion(s) dropped by the checks` }), h("ul", {}, state.dropped.map((d) => h("li", {}, h("strong", { text: d.name }), `: ${d.reasons.join("; ")}`)))) : null,
    h("div", { class: "suggestions" }, (state.suggestions || []).map((s, i) => suggestionCard(s, i))),
  );
}

async function suggestRules(button, status) {
  button.disabled = true;
  const started = performance.now();
  status.replaceChildren(h("span", { class: "spinner" }), "Asking the local model… (can take a minute)");
  try {
    const out = await api("POST", "/api/suggest", { api: state.run.api, fields: suggestFields(state.run) });
    state.suggestions = out.suggestions.map((s) => ({ ...s, state: "new" }));
    state.dropped = out.dropped;
    state.suggestStatus = `${out.suggestions.length} suggestion(s) in ${Math.round((performance.now() - started) / 1000)} s, using ${out.library}.`;
  } catch (err) {
    state.suggestStatus = err.message;
  }
  $("#suggest-panel").replaceWith(renderSuggestPanel());
}

function suggestionCard(s, index) {
  const r = s.rule;
  const out = h("div", { class: "suggest-test" });
  const addBtn = h("button", { type: "button", class: "primary small", text: s.state === "added" ? "Added" : "Add as rule", disabled: !s.valid || s.state === "added", title: s.valid ? "" : "Fix the flagged problems with Edit first", onclick: () => addSuggestion(s, addBtn) });
  return h(
    "div",
    { class: `suggestion ${s.valid ? "" : "flagged"} ${s.state}` },
    h("div", { class: "row between" }, h("span", {}, badge("Suggested by AI", "ai"), " ", h("strong", { text: r.name })), s.state === "added" ? badge("added", "ok") : null),
    h("div", { class: "small muted", text: `${r.issueType} → ${r.team} · uses ${apisOfRule(r).map(apiName).join(", ") || "?"}` }),
    h("ul", { class: "cond-list" }, r.conditions.map((c) => h("li", { class: "mono small", text: condText(c) }))),
    r.reply ? h("blockquote", { class: "reply small", text: r.reply }) : null,
    s.problems.length ? h("ul", { class: "problems small" }, s.problems.map((p) => h("li", { text: p }))) : null,
    h(
      "div",
      { class: "row" },
      h("button", { type: "button", class: "small", text: "Test on this response", onclick: () => testSuggestion(r, out) }),
      h("button", { type: "button", class: "small", text: "Edit", onclick: () => editSuggestion(s) }),
      addBtn,
      h("button", { type: "button", class: "small", text: "Dismiss", onclick: () => dismissSuggestion(index) }),
    ),
    out,
  );
}

async function testSuggestion(rule, out) {
  try {
    const res = await api("POST", "/api/rules/evaluate", { rule, facts: state.run.facts });
    const result = res.results[0];
    const kind = result.status === "matched" ? "ok" : result.status === "could-not-check" ? "warn" : "muted";
    out.replaceChildren(h("div", { class: "row" }, badge(ruleStatusLabels[result.status], kind), res.match ? h("span", { class: "small", text: res.match.reply }) : null), conditionsTable(runAsCheck(state.run), result.conditions, state.run.runId));
  } catch (err) {
    out.replaceChildren(h("div", { class: "card error", text: err.message }));
  }
}

function editSuggestion(s) {
  state.selectedId = null;
  state.draft = { ...structuredClone(s.rule), id: "", fromSuggestion: true };
  s.state = "editing";
  renderRuleList();
  renderEditor();
  $("#editor-pane").scrollIntoView(scrollOpts);
}

async function addSuggestion(s, button) {
  button.disabled = true;
  try {
    await api("POST", "/api/rules", { rule: { ...s.rule, enabled: true } });
    s.state = "added";
    await loadRules();
    $("#suggest-panel").replaceWith(renderSuggestPanel());
    notify(`Added "${s.rule.name}" as the last rule.`);
  } catch (err) {
    button.disabled = false;
    flashError(err.message);
  }
}

function dismissSuggestion(index) {
  state.suggestions = state.suggestions.filter((_, i) => i !== index);
  $("#suggest-panel").replaceWith(renderSuggestPanel());
}

function renderRuleFilter() {
  const select = $("#rule-filter");
  select.replaceChildren(h("option", { value: "", text: "any API" }), ...state.apis.map((a) => h("option", { value: a.id, text: a.name, selected: state.ruleFilter === a.id })));
}

/* ----- Describe a rule in plain words ----- */

let describeCounter = 0;

function renderDescribePanel() {
  const input = h("textarea", { rows: 2, id: "describe-text", placeholder: 'e.g. "editCount should be less than 3" or "permit is not active and there is an ITC reference, send to Q-Mobility with the reference"' });
  const status = h("span", { class: "status", role: "status" });
  const button = h("button", { type: "button", class: "primary", text: "Turn into a rule", onclick: () => describeRule(input, button, status) });
  input.addEventListener("keydown", (e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && button.click());
  return h(
    "div",
    { class: "card describe-card", id: "describe-panel" },
    h("h3", {}, "Describe a rule ", h("span", { class: "muted small", text: "in plain words; the local AI maps it onto the fields above, code checks every part, and anything unclear is asked, not guessed" })),
    input,
    h("div", { class: "row" }, button, status),
    h("div", { id: "describe-previews" }, state.described.map(describeCard)),
  );
}

async function describeRule(input, button, status) {
  const description = input.value.trim();
  if (!description) return void (status.textContent = "Describe the rule first.");
  button.disabled = true;
  status.replaceChildren(h("span", { class: "spinner" }), "Reading the description…");
  const started = performance.now();
  try {
    const out = await api("POST", "/api/describe", { description, api: state.run.api, facts: state.run.facts });
    const preview = { id: ++describeCounter, description, output: out.output, confirmed: {}, result: { rule: out.rule, questions: out.questions, notes: out.notes }, test: null };
    state.described = [preview, ...state.described];
    status.textContent = `Read in ${Math.round(performance.now() - started)} ms.`;
    input.value = "";
    await testDescribed(preview);
  } catch (err) {
    status.textContent = err.message;
  } finally {
    button.disabled = false;
  }
  redrawDescribed();
}

function redrawDescribed() {
  const box = $("#describe-previews");
  if (box) box.replaceChildren(...state.described.map(describeCard));
}

/** Runs the rule's checked conditions on the fetched facts, so each shows pass/fail and its actual value. */
async function testDescribed(preview) {
  const rule = preview.result.rule;
  if (!rule.conditions.length) return void (preview.test = null);
  try {
    const res = await api("POST", "/api/rules/evaluate", { rule: { ...rule, issueType: "any" }, facts: state.run.facts });
    preview.test = res.results[0];
  } catch (err) {
    preview.test = { error: err.message };
  }
}

/** Re-checks the rule after the owner answered a question (code only, no model). */
async function recheckDescribed(preview) {
  try {
    const out = await api("POST", "/api/describe/check", { description: preview.description, output: preview.output, facts: state.run.facts, confirmed: preview.confirmed });
    preview.result = out;
    await testDescribed(preview);
  } catch (err) {
    flashError(err.message);
  }
  redrawDescribed();
}

function describeCard(p) {
  const { rule, questions, notes } = p.result;
  const canAdd = !questions.length && rule.conditions.length && rule.team && p.state !== "added";
  return h(
    "div",
    { class: `described ${questions.length ? "open-questions" : "ready"} ${p.state || ""}`, "data-preview": p.id },
    h("div", { class: "row between" }, h("span", {}, badge("From your description", "ai"), " ", h("strong", { text: rule.name })), p.state === "added" ? badge("added", "ok") : questions.length ? badge(`${questions.length} question${questions.length > 1 ? "s" : ""}`, "warn") : badge("ready", "ok")),
    h("blockquote", { class: "said", text: `“${p.description}”` }),
    h("div", { class: "small" }, h("span", { class: "muted", text: "Conditions (all must hold):" })),
    rule.conditions.length ? h("ul", { class: "cond-list" }, rule.conditions.map((c) => h("li", { class: "mono small", text: condText(c) }))) : h("p", { class: "muted small", text: "None yet." }),
    h("div", { class: "small" }, h("span", { class: "muted", text: "Team: " }), rule.team || "—", h("span", { class: "muted", text: " · Issue type: " }), rule.issueType),
    rule.reply ? h("blockquote", { class: "reply small", text: rule.reply }) : null,
    notes?.length ? h("ul", { class: "notes small muted" }, notes.map((n) => h("li", { text: n }))) : null,
    questions.length ? h("div", { class: "questions" }, questions.map((q) => questionBox(p, q))) : null,
    p.test ? describedTest(p) : null,
    h(
      "div",
      { class: "row" },
      h("button", { type: "button", class: "primary small", text: p.state === "added" ? "Added" : "Add as rule", disabled: !canAdd, title: canAdd ? "" : "Answer the questions first", onclick: () => addDescribed(p) }),
      h("button", { type: "button", class: "small", text: "Edit", onclick: () => editDescribed(p) }),
      h("button", { type: "button", class: "small", text: "Discard", onclick: () => ((state.described = state.described.filter((x) => x !== p)), redrawDescribed()) }),
    ),
  );
}

function describedTest(p) {
  if (p.test.error) return h("div", { class: "card error", text: p.test.error });
  const kind = p.test.status === "matched" ? "ok" : p.test.status === "could-not-check" ? "warn" : "muted";
  return h("div", { class: "describe-test" }, h("div", { class: "small" }, "On the fetched response: ", badge(ruleStatusLabels[p.test.status], kind)), conditionsTable(runAsCheck(state.run), p.test.conditions, state.run.runId));
}

/** One question with the ways to answer it. Answers edit the model's output and are re-checked by code. */
function questionBox(p, q) {
  const answer = (fn) => () => {
    fn();
    recheckDescribed(p);
  };
  const box = h("div", { class: "question" }, h("p", { class: "qtext", text: q.text }));
  if (q.kind === "team" || q.kind === "issueType") {
    box.append(h("div", { class: "row" }, q.options.map((o) => h("button", { type: "button", class: "small", text: o, onclick: answer(() => ((p.output[q.kind] = o), (p.confirmed[q.kind] = true))) }))));
    return box;
  }
  if (q.kind === "placeholder") {
    const swap = (to) => answer(() => (p.output.reply = p.output.reply.split(`{${q.placeholder}}`).join(to)));
    box.append(h("div", { class: "row" }, q.options.map((o) => h("button", { type: "button", class: "small mono", text: o, onclick: swap(`{${o}}`) })), h("button", { type: "button", class: "small", text: "Remove it from the reply", onclick: swap("") })));
    return box;
  }
  box.append(conditionAnswer(p, q, answer));
  return box;
}

/** Fact / test / value pickers prefilled with what the model wrote; "Use" re-checks the condition. */
function conditionAnswer(p, q, answer) {
  const c = { ...q.condition };
  const factInput = q.options.length && q.kind === "fact"
    ? h("select", { class: "mono", onchange: (e) => (c.fact = e.target.value) }, h("option", { value: "", text: "Pick a field…" }), q.options.map((o) => h("option", { value: o, text: o })))
    : h("input", { class: "mono", list: "fact-options", value: c.fact, oninput: (e) => (c.fact = e.target.value.trim()) });
  if (q.options.length && q.kind === "fact") c.fact = "";
  const opSelect = h("select", { onchange: (e) => (c.op = e.target.value) }, ops.map((o) => h("option", { value: o.op, text: opText(o.op), selected: o.op === c.op })));
  const value = h("input", { class: "value", list: "compare-options", value: c.value, placeholder: "value", oninput: (e) => (c.value = e.target.value) });
  const use = (cond) =>
    answer(() => {
      const next = { ...cond, confirmed: true };
      if (q.index !== null && q.index !== undefined) p.output.conditions = p.output.conditions.map((x, i) => (i === q.index ? next : x));
      else {
        p.output.conditions = [...p.output.conditions, next];
        p.output.questions = p.output.questions.filter((_, i) => i !== q.modelIndex);
      }
    });
  const remove = answer(() => {
    if (q.index !== null && q.index !== undefined) p.output.conditions = p.output.conditions.filter((_, i) => i !== q.index);
    else p.output.questions = p.output.questions.filter((_, i) => i !== q.modelIndex);
  });
  const quick = q.kind === "polarity" ? [h("button", { type: "button", class: "small", text: `${c.fact} ✓ is true`, onclick: use({ ...c, op: "isTrue", value: "" }) }), h("button", { type: "button", class: "small", text: `${c.fact} ✗ is false`, onclick: use({ ...c, op: "isFalse", value: "" }) })] : [];
  return h(
    "div",
    { class: "answer" },
    quick.length ? h("div", { class: "row" }, quick) : null,
    h("div", { class: "row" }, factInput, opSelect, value, h("button", { type: "button", class: "small primary", text: "Use", onclick: () => use(c)() }), h("button", { type: "button", class: "small", text: "Leave this part out", onclick: remove })),
  );
}

async function addDescribed(p) {
  try {
    await api("POST", "/api/rules", { rule: { ...p.result.rule, enabled: true } });
    p.state = "added";
    await loadRules();
    notify(`Added "${p.result.rule.name}" as the last rule.`);
  } catch (err) {
    flashError(err.message);
  }
  redrawDescribed();
}

function editDescribed(p) {
  const { rule } = p.result;
  state.selectedId = null;
  state.draft = { ...structuredClone(rule), id: "", team: rule.team || teams[0], conditions: rule.conditions.length ? structuredClone(rule.conditions) : [{ fact: "", op: "equals", value: "" }], fromDescription: true };
  renderRuleList();
  renderEditor();
  $("#editor-pane").scrollIntoView(scrollOpts);
}

/* ---------- tabs and start ---------- */

function setupTabs() {
  for (const tab of document.querySelectorAll("[data-tab]")) {
    tab.addEventListener("click", () => showTab(tab.dataset.tab));
  }
  showTab(location.hash === "#rules" ? "rules" : "check");
}

function showTab(name) {
  for (const tab of document.querySelectorAll("[data-tab]")) tab.setAttribute("aria-selected", String(tab.dataset.tab === name));
  $("#tab-check").hidden = name !== "check";
  $("#tab-rules").hidden = name !== "rules";
  history.replaceState(null, "", name === "rules" ? "#rules" : "#check");
}

async function start() {
  setupTabs();
  setupCheckTab();
  $("#new-rule").addEventListener("click", newRule);
  $("#rule-filter").addEventListener("change", (e) => ((state.ruleFilter = e.target.value), renderRuleList()));
  await loadCatalog();
  await loadApis();
  await loadRules().catch((err) => flashError(err.message));
  renderEditor();
}

start();
