// Rules portal UI: plain DOM, no build step. Talks to the rules portal server (rules-portal/server.mjs).
// All text from the server is written with textContent, never innerHTML.

const teams = [
  "Zayed Authority customer service",
  "Q-Mobility",
  "TAMM / API technical team",
  "Reply to the customer directly",
];
const defaultIssueTypes = ["any", "View or download the document", "Add or verify a vehicle", "Renew permit"];
// value: "yes" = required, "optional" = optional day offset, "no" = no value.
const ops = [
  { op: "equals", label: "equals", value: "yes" },
  { op: "notEquals", label: "does not equal", value: "yes" },
  { op: "oneOf", label: "is one of", value: "yes", hint: "comma-separated" },
  { op: "contains", label: "contains", value: "yes" },
  { op: "isEmpty", label: "is empty", value: "no" },
  { op: "isNotEmpty", label: "is not empty", value: "no" },
  { op: "isTrue", label: "is true", value: "no" },
  { op: "isFalse", label: "is false", value: "no" },
  { op: "atLeast", label: "is at least", value: "yes" },
  { op: "atMost", label: "is at most", value: "yes" },
  { op: "dateBeforeToday", label: "date before today", value: "optional", hint: "day offset, e.g. -90" },
  { op: "dateOnOrAfterToday", label: "date on/after today", value: "optional", hint: "day offset, e.g. -90" },
  { op: "exists", label: "exists", value: "no" },
  { op: "missing", label: "is missing", value: "no" },
];
const opByName = new Map(ops.map((o) => [o.op, o]));
const lookupStatusLabels = { ok: "ok", "not-found": "not found", failed: "failed", running: "calling…" };
const ruleStatusLabels = { matched: "matched", "not-matched": "not matched", "could-not-check": "could not check" };
const permitNotActiveText =
  "TAMM only lists active permits, so this permit is not active yet (or no longer); until it is active its document cannot be shown or downloaded.";
const copiedResetMs = 1500;
const highlightMs = 1600;
const deleteConfirmMs = 3000;

const state = { catalog: [], rules: [], selectedId: null, draft: null, mock: false };
let runCounter = 0;

/* ---------- DOM helpers ---------- */

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") el.className = value;
    else if (key === "text") el.textContent = value;
    else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key in el && typeof value !== "string") el[key] = value;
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
  if (state.mock) return mockApi(method, path, body);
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
  if (state.mock) return mockCheck(body, onEvent);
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
  } else {
    const { type: _t, event: _e, ...rest } = event;
    Object.assign(acc, rest);
  }
  onEvent?.(acc);
}

function lookupKey(lookup, index) {
  return lookup.id ?? lookup.callId ?? `${lookup.name}|${lookup.input ?? ""}` ?? String(index);
}

/* ---------- facts and sources ---------- */

function factEntries(check) {
  const facts = check.facts || {};
  return Object.entries(facts).map(([path, raw]) => {
    const wrapped = raw && typeof raw === "object" && "value" in raw && ("source" in raw || "lookup" in raw);
    return {
      path,
      value: wrapped ? raw.value : raw,
      source: wrapped ? raw.source ?? raw.lookup : check.factSources?.[path] ?? check.sources?.[path],
    };
  });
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
  const appNo = factValue(check, "request.applicationNumber") ?? check.read?.identifiers?.applicationNumber;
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
      ? h("table", { class: "grid" }, h("thead", {}, h("tr", {}, ["#", "API", "Why", "Input", "Result", "Time", ""].map((t) => h("th", { text: t })))), h("tbody", {}, rows))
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
          h("td", { text: `${opByName.get(c.op)?.label || c.op}${c.value !== undefined && c.value !== "" ? ` ${c.value}` : ""}` }),
          h("td", { class: "mono", text: show(c.actual) }),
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
  $("#fact-options").replaceChildren(...state.catalog.map((f) => h("option", { value: f.fact, label: f.label ? `${f.label}${f.example !== undefined ? ` — e.g. ${f.example}` : ""}` : undefined })));
}

function refreshIssueTypes() {
  const types = [...new Set([...defaultIssueTypes, ...state.rules.map((r) => r.issueType).filter(Boolean)])];
  $("#issue-type-options").replaceChildren(...types.map((t) => h("option", { value: t })));
}

function renderRuleList() {
  const list = $("#rule-list");
  list.replaceChildren(
    ...state.rules.map((rule, i) =>
      h(
        "li",
        { class: `${rule.id === state.selectedId ? "selected" : ""} ${rule.enabled === false ? "disabled" : ""}` },
        h("span", { class: "order", text: String(i + 1) }),
        h("label", { class: "toggle", title: rule.enabled === false ? "Disabled" : "Enabled" }, h("input", { type: "checkbox", checked: rule.enabled !== false, onchange: (e) => toggleRule(rule, e.target.checked) })),
        h("button", { class: "rule-pick", onclick: () => selectRule(rule.id) }, h("strong", { text: rule.name || "(unnamed)" }), h("span", { class: "muted small", text: `${rule.issueType || "any"} → ${rule.team || "?"}` })),
        h("span", { class: "moves" }, h("button", { class: "icon", text: "↑", title: "Move up", disabled: i === 0, onclick: () => moveRule(i, -1) }), h("button", { class: "icon", text: "↓", title: "Move down", disabled: i === state.rules.length - 1, onclick: () => moveRule(i, 1) })),
      ),
    ),
  );
  if (!state.rules.length) list.replaceChildren(h("li", { class: "muted", text: "No rules yet." }));
}

async function toggleRule(rule, enabled) {
  try {
    await api("POST", "/api/rules", { rule: { ...rule, enabled } });
    await loadRules();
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
      h("h2", { text: d.id ? "Edit rule" : "New rule" }),
      field("Name", h("input", { required: true, value: d.name || "", oninput: (e) => (d.name = e.target.value), placeholder: "e.g. Renewal too early" })),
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
      !c.fact ? h("span", { class: "muted", text: "Pick a fact from the list" }) : entry ? h("span", {}, h("span", { text: entry.label || "" }), entry.example !== undefined ? h("span", { class: "muted mono", text: ` e.g. ${show(entry.example)}` }) : null) : h("span", { class: "warn-text", text: "Not in the catalog (check the spelling)" }),
    );
  };
  drawInfo();
  const value = h("input", { class: "value", value: c.value ?? "", oninput: (e) => (c.value = e.target.value) });
  const syncValue = () => {
    const m = meta();
    value.disabled = m.value === "no";
    value.placeholder = m.value === "no" ? "no value" : m.hint || "value";
    if (m.value === "no") (value.value = ""), (c.value = "");
  };
  syncValue();
  return h(
    "div",
    { class: "cond-row" },
    h("div", { class: "fact-col" }, h("input", { class: "mono", list: "fact-options", value: c.fact || "", placeholder: "fact, e.g. permit.isRenewable", oninput: (e) => ((c.fact = e.target.value.trim()), drawInfo()) }), info),
    h("select", { onchange: (e) => ((c.op = e.target.value), syncValue()) }, ops.map((o) => h("option", { value: o.op, text: o.label, selected: o.op === c.op }))),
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
  return {
    ...d,
    name: (d.name || "").trim(),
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
  state.mock = new URLSearchParams(location.search).has("mock") || !(await serverIsUp());
  $("#mock-badge").hidden = !state.mock;
  setupTabs();
  setupCheckTab();
  $("#new-rule").addEventListener("click", newRule);
  await loadCatalog();
  await loadRules().catch((err) => flashError(err.message));
  renderEditor();
}

async function serverIsUp() {
  try {
    const res = await fetch("/api/rules");
    return res.ok;
  } catch {
    return false;
  }
}

/* ---------- temporary browser mock (removed once the server is merged) ---------- */
/* MOCK-START */
const mockStore = {
  rules: [
    { id: "r1", name: "Permit not active, document with Q-Mobility", enabled: true, order: 1, issueType: "View or download the document", conditions: [{ fact: "permit.inActiveList", op: "isFalse", value: "" }, { fact: "request.itcReferenceNumber", op: "isNotEmpty", value: "" }], team: "Q-Mobility", reply: "Please assign the ticket to Q-Mobility as from ZA backend the parking permit has been pushed to Q-Mobility with reference number {request.itcReferenceNumber} and they are pushing the document to the TAMM AD-locker." },
    { id: "r2", name: "Wrong plate category", enabled: true, order: 2, issueType: "Add or verify a vehicle", conditions: [{ fact: "vehicle.errorCode", op: "equals", value: "412" }, { fact: "vehicle.foundUnderOtherCategory", op: "isTrue", value: "" }], team: "Zayed Authority customer service", reply: "There's no technical issue, kindly assign the ticket to Zayed Authority customer service..." },
    { id: "r3", name: "Renewal too early", enabled: true, order: 3, issueType: "Renew permit", conditions: [{ fact: "permit.inActiveList", op: "isTrue", value: "" }, { fact: "permit.isRenewable", op: "equals", value: "false" }, { fact: "permit.expiryDate", op: "dateOnOrAfterToday", value: "" }], team: "Zayed Authority customer service", reply: "... the expiry of the parking permit is {permit.expiryDate}, hence they are not eligible to apply for the renewal at this moment." },
  ],
  catalog: [
    { fact: "request.serviceNameEn", label: "service name", example: "Sample Parking Permit" },
    { fact: "request.itcReferenceNumber", label: "Q-Mobility reference", example: "2-0000000000" },
    { fact: "request.permitEndDate", label: "permit end date", example: "2027-01-01" },
    { fact: "permit.inActiveList", label: "in the active permit list", example: true },
    { fact: "permit.isRenewable", label: "can be renewed", example: false },
    { fact: "permit.expiryDate", label: "permit expiry date", example: "2027-01-01" },
    { fact: "vehicle.found", label: "vehicle found", example: false },
    { fact: "vehicle.errorCode", label: "AD Police error code", example: 412 },
    { fact: "vehicle.foundUnderOtherCategory", label: "found under another plate category", example: true },
    { fact: "lookup.permitRequest.status", label: "permit request lookup", example: "ok" },
  ],
};

async function mockApi(method, path, body) {
  if (method === "GET" && path === "/api/rules") return { rules: structuredClone(mockStore.rules) };
  if (method === "GET" && path === "/api/facts/catalog") return mockStore.catalog;
  if (method === "POST" && path === "/api/rules") {
    const rule = { ...body.rule, id: body.rule.id || `r${Date.now().toString(36)}` };
    const i = mockStore.rules.findIndex((r) => r.id === rule.id);
    mockStore.rules = i >= 0 ? mockStore.rules.map((r) => (r.id === rule.id ? rule : r)) : [...mockStore.rules, { ...rule, order: mockStore.rules.length + 1 }];
    return { rule };
  }
  if (method === "POST" && path === "/api/rules/order") {
    mockStore.rules = body.ids.map((id, i) => ({ ...mockStore.rules.find((r) => r.id === id), order: i + 1 }));
    return {};
  }
  if (method === "DELETE") {
    mockStore.rules = mockStore.rules.filter((r) => `/api/rules/${r.id}` !== path);
    return {};
  }
  throw new Error("Mock: unknown route");
}

async function mockCheck(body, onEvent) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const acc = { lookups: [], skipped: [{ name: "AD Police vehicle", reason: "no plate in ticket" }] };
  const calls = [
    { id: "permitRequest", name: "Permit request", endpoint: "getParkingPermitRequest", reason: "application number in ticket", input: "PPXXX-…0001", status: "ok", httpStatus: 200, success: true, ms: 420, response: { serviceNameEn: "Sample Parking Permit", itcReferenceNumber: "2-0000000000", requestorEmiratesId: "784…1111" } },
    { id: "landingRequester", name: "Permit list (requester)", endpoint: "parkingPermitLandingPage", reason: "requester EID from permit request", input: "784…1111", status: "ok", httpStatus: 200, success: true, ms: 310, count: 0, response: { permits: [] } },
  ];
  for (const call of calls) {
    applyEvent(acc, { type: "lookup-start", lookup: { ...call, status: "running", ms: undefined, response: undefined } }, onEvent);
    await wait(call.ms);
    applyEvent(acc, { type: "lookup-end", lookup: call }, onEvent);
  }
  const facts = {
    "request.serviceNameEn": { value: "Sample Parking Permit", source: "permitRequest" },
    "request.itcReferenceNumber": { value: "2-0000000000", source: "permitRequest" },
    "permit.inActiveList": { value: false, source: "landingRequester" },
    "lookup.permitRequest.status": { value: "ok", source: "permitRequest" },
  };
  const rules = body.rule ? [body.rule] : mockStore.rules.filter((r) => r.enabled !== false);
  const results = rules.map((r) => mockEvaluate(r, facts));
  const hit = results.find((r) => r.status === "matched");
  const rule = hit && rules.find((r) => r.id === hit.ruleId);
  const match = rule ? { ruleId: rule.id, team: rule.team, reply: rule.reply.replace(/\{([^}]+)\}/g, (m, k) => (facts[k] ? String(facts[k].value) : m)) } : null;
  return { ...acc, read: { issueType: "View or download the document", identifiers: { applicationNumber: "PPXXX-…0001" } }, facts, results, match };
}

function mockEvaluate(rule, facts) {
  const conditions = rule.conditions.map((c) => {
    const f = facts[c.fact];
    if (!f) return { ...c, actual: undefined, pass: null };
    const v = f.value;
    const pass = c.op === "isFalse" ? v === false : c.op === "isTrue" ? v === true : c.op === "isNotEmpty" ? v !== "" && v !== null : c.op === "equals" ? String(v) === c.value : null;
    return { ...c, actual: v, pass, source: f.source };
  });
  const status = conditions.some((c) => c.pass === false) ? "not-matched" : conditions.some((c) => c.pass === null) ? "could-not-check" : "matched";
  return { ruleId: rule.id, name: rule.name, status, conditions };
}
/* MOCK-END */

start();
