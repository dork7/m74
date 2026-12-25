// Rules portal UI: plain DOM, no build step. Talks to the rules portal server (rules-portal/server.mjs).
// All text from the server is written with textContent, never innerHTML.

const teams = [
  "Zayed Authority customer service",
  "Q-Mobility",
  "TAMM / API technical team",
  "Reply to the customer directly",
];
const defaultIssueTypes = ["any", "View or download the document", "Add or verify a vehicle", "Renew permit"];
// Each test in words, for interpretations and evidence; the owner never picks these directly.
const ops = [
  { op: "equals", label: "is" },
  { op: "notEquals", label: "is not" },
  { op: "greaterThan", label: "is more than" },
  { op: "atLeast", label: "is at least" },
  { op: "lessThan", label: "is less than" },
  { op: "atMost", label: "is at most" },
  { op: "oneOf", label: "is one of" },
  { op: "contains", label: "contains" },
  { op: "isEmpty", label: "is empty" },
  { op: "isNotEmpty", label: "is present" },
  { op: "isTrue", label: "is yes" },
  { op: "isFalse", label: "is no" },
  { op: "dateBeforeToday", label: "is before today" },
  { op: "dateOnOrAfterToday", label: "is today or later" },
  { op: "exists", label: "is present" },
  { op: "missing", label: "is missing" },
];
const opByName = new Map(ops.map((o) => [o.op, o]));
// Where each kind of data comes from, so labels from different sources never read the same.
const sourceLabels = { request: "Permit request", permit: "Active permit", pod: "PoD card", vehicle: "Vehicle" };
const familiarLabels = {
  "request.serviceNameEn": "Permit service",
  "request.itcReferenceNumber": "Q-Mobility reference",
  "permit.inActiveList": "Application in the active permit list",
  "permit.count": "Permits linked to the Emirates ID",
  "permit.activeApplicationId": "Active permit application number",
  "permit.replacesTicketApplication": "Active permit replaces the ticket application",
  "permit.otherActiveApplications": "Other active permits for the same service",
  "permit.isRenewable": "Renewal available",
  "permit.expiryDate": "Active permit expiry date",
  "pod.expiryDate": "PoD card expiry date",
  "request.editCount": "Vehicle replacement count",
  "vehicle.errorCode": "Vehicle lookup result code",
  "vehicle.foundUnderOtherCategory": "Vehicle found under another plate category",
};
/** A field's name for people: a familiar name, else "<source>: <label>", never the raw path. */
function factLabel(path) {
  if (familiarLabels[path]) return familiarLabels[path];
  // Rules from saved resolutions name fields no known API returns yet as "? field not confirmed: …".
  if (String(path).startsWith("?")) return String(path);
  const [source, ...rest] = String(path || "field").split(".");
  const label = state.catalog.find((item) => item.fact === path)?.label || rest.join(" ").replace(/([A-Z])/g, " $1").trim();
  const words = label.replace(/\bEn$/, "(English)").replace(/\bAr$/, "(Arabic)").toLowerCase();
  return sourceLabels[source] ? `${sourceLabels[source]}: ${words}` : label;
}
/** A value as shown on screen: in full (the owner asked for unmasked details). */
function shownValue(value) {
  if (value === undefined || value === null) return "—";
  return String(value);
}
const lookupStatusLabels = { ok: "ok", "not-found": "not found", failed: "failed", running: "calling…" };
const ruleStatusLabels = { matched: "matched", "not-matched": "not matched", "could-not-check": "could not check" };
const permitNotActiveText =
  "The fetched active permit lists do not show this application. This is separate evidence from the permit request and does not establish the cause of the customer's issue or whether renewal is allowed.";
const copiedResetMs = 1500;
const highlightMs = 1600;
const deleteConfirmMs = 3000;

const state = { catalog: [], rules: [], builtIn: [], selectedId: null, draft: null, run: null, described: [], previewTicket: "", mode: "real", scenarios: [], env: { environment: "staging", mock: false, environments: {}, message: null } };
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
    check.mode === "mock" ? h("p", { class: "mock-badge", text: "Mock data: these lookups came from invented test customers, not TAMM." }) : null,
    environmentTag(check.environment),
    renderVerdict(check),
    renderPermitNotActive(check, runId),
    renderPermitReplaced(check),
    renderRead(check),
    renderCalls(check, runId, { live: false }),
    renderRuleResults(check, runId),
    renderFacts(check, runId),
  );
}

function renderVerdict(check) {
  const match = check.match;
  const unknown = (check.results || []).filter((r) => r.status === "could-not-check");
  if (!match && check.fallback) return renderFallback(check.fallback);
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

/** The built-in "No details to look up" outcome: the ticket gave nothing to look up and no recognised problem. */
function renderFallback(fallback) {
  return h(
    "div",
    { class: "card verdict none fallback", "data-fallback": fallback.ruleId },
    h("div", { class: "row between" }, h("h2", { text: fallback.message }), copyButton(fallback.message)),
    h("p", { class: "muted", text: `Built-in rule: ${fallback.name}` }),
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

/** When the ticket's application was replaced by a newer one (renewal or amendment), say which permit the facts describe. */
function renderPermitReplaced(check) {
  const replaced = factValue(check, "permit.replacesTicketApplication");
  if (replaced !== true && replaced !== "true") return null;
  const active = factValue(check, "permit.activeApplicationId");
  const ticketApp = factValue(check, "request.zhoApplicationId") ?? check.read?.identifiers?.applicationId;
  const others = factValue(check, "permit.otherActiveApplications");
  return h(
    "div",
    { class: "card replaced" },
    h("h3", { text: `Active permit is ${shownValue(active)}, which replaces ${shownValue(ticketApp)}` }),
    h("p", { class: "muted", text: "The ticket's application is not in the active permit list, but the list has a permit for the same customer and service. The Active permit facts below come from that permit." }),
    others ? h("p", { class: "muted", text: `Other active permits for the same service: ${others}` }) : null,
  );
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
    h("h2", { text: "Active permit list evidence" }),
    h("p", {
      text: `A permit request was found for application ${shownValue(Array.isArray(appNo) ? appNo[0] : appNo)}${service ? ` (${service})` : ""}. The completed active permit list lookups did not include it.`,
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
      ids.flatMap(([k, v]) => [h("dt", { text: ({applicationId:"Application number",emiratesIds:"Emirates IDs",plate:"Vehicle plate"})[k] || factLabel(k) }), h("dd", { text: Array.isArray(v) ? v.map(shownValue).join(", ") : inputText(v) })]),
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
    check.fallback ? h("div", { class: "rule-result matched" }, badge("matched", "ok"), " ", h("strong", { text: check.fallback.name }), h("span", { class: "muted small", text: " — built in, checked last" }), " ", badge("used", "ok")) : null,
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
    h("thead", {}, h("tr", {}, ["", "Evidence", "Rule expects", "Found", "From"].map((t) => h("th", { text: t })))),
    h(
      "tbody",
      {},
      conditions.map((c) => {
        const pass = c.pass === true ? ["✓", "pass"] : c.pass === false ? ["✗", "fail"] : ["?", "unknown"];
        return h(
          "tr",
          { class: pass[1] },
          h("td", { class: `mark ${pass[1]}`, text: pass[0], title: pass[1] }),
          h("td", { text: factLabel(c.fact) }),
          h("td", { text: conditionWords(c, false) }),
          h("td", {}, shownValue(c.actual), c.target !== undefined && c.target !== null ? h("span", { class: "muted", text: ` compared with ${shownValue(c.target)}` }) : null),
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
        .filter((f) => !needle || factLabel(f.path).toLowerCase().includes(needle) || shownValue(f.value).toLowerCase().includes(needle))
        .map((f) => h("tr", {}, h("td", { text: factLabel(f.path) }), h("td", { text: shownValue(f.value) }), h("td", {}, sourceLink(check, f.source, runId)))),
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
  state.builtIn = data.builtIn || [];
  renderRuleList();
}

async function loadCatalog() {
  try {
    const data = await api("GET", "/api/facts/catalog");
    state.catalog = Array.isArray(data) ? data : data.catalog || data.facts || [];
  } catch {
    state.catalog = [];
  }
}

function renderRuleList() {
  const list = $("#rule-list");
  const shown = state.rules.map((rule, i) => ({ rule, i }));
  list.replaceChildren(
    ...shown.map(({ rule, i }) =>
      h(
        "li",
        { class: `${rule.id === state.selectedId ? "selected" : ""} ${rule.enabled === false ? "disabled" : ""}` },
        h("span", { class: "order", text: String(i + 1) }),
        h("label", { class: "toggle", title: rule.enabled === false ? "Disabled" : "Enabled" }, h("input", { type: "checkbox", checked: rule.enabled !== false, onchange: (e) => toggleRule(rule, e.target.checked) })),
        h("button", { class: "rule-pick", onclick: () => selectRule(rule.id) }, h("strong", { text: rule.name || "(unnamed)" }), rule.description ? h("span", { class: "rule-desc", text: `“${rule.description}”` }) : null, h("span", { class: "muted small", text: `${rule.issueType || "any"} → ${rule.team || "?"}` }), h("span", { class: "rule-summary", text: (rule.conditions || []).map((c) => conditionWords(c)).join(" · ") })),
        h("span", { class: "moves" }, h("button", { class: "icon", text: "↑", title: "Move up", disabled: i === 0, onclick: () => moveRule(i, -1) }), h("button", { class: "icon", text: "↓", title: "Move down", disabled: i === state.rules.length - 1, onclick: () => moveRule(i, 1) })),
      ),
    ),
  );
  if (!shown.length) list.replaceChildren(h("li", { class: "muted", text: "No rules yet." }));
  list.append(...state.builtIn.map((rule, i) => builtInListItem(rule, state.rules.length + i + 1)));
}

/** A built-in rule: always last, read-only, so it has no on/off box and no move buttons. */
function builtInListItem(rule, position) {
  return h(
    "li",
    { class: `built-in ${rule.id === state.selectedId ? "selected" : ""}`, "data-built-in": rule.id },
    h("span", { class: "order", text: String(position) }),
    h("button", { class: "rule-pick", onclick: () => selectRule(rule.id) }, h("strong", { text: rule.name }), h("span", { class: "rule-desc", text: `“${rule.description}”` }), h("span", { class: "muted small" }, badge("built in", "run"), "always checked last; cannot be edited or deleted")),
  );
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
  state.draft = structuredClone(state.rules.find((r) => r.id === id) || state.builtIn.find((r) => r.id === id));
  state.described = [];
  renderRuleList();
  renderEditor();
}

function newRule() {
  state.selectedId = null;
  state.draft = { id: "", description: "" };
  state.described = [];
  renderRuleList();
  renderEditor();
}

/** A condition's value in words: day offsets as "N days", other facts by their label. */
function valueWords(c) {
  if (!c.value) return "";
  if (c.op === "dateBeforeToday" || c.op === "dateOnOrAfterToday") return ` (${c.value > 0 ? "+" : ""}${c.value} days)`;
  return ` ${state.catalog.some((item) => item.fact === c.value) ? factLabel(c.value) : c.value}`;
}

function conditionWords(c, withFact = true) {
  const verb = opByName.get(c.op)?.label || "matches";
  return `${withFact ? `${factLabel(c.fact)} ` : ""}${verb}${valueWords(c)}`;
}

/** The whole rule as one sentence, e.g. "For Renew permit tickets, when Permit service is X: send to Y." */
function ruleSentence(rule) {
  const scope = !rule.issueType || rule.issueType === "any" ? "For any ticket" : `For "${rule.issueType}" tickets`;
  const when = (rule.conditions || []).map((c) => conditionWords(c)).join(", and ") || "(no conditions yet)";
  return `${scope}, when ${when}: send to ${rule.team || "(no team yet)"}.`;
}

/** Reply text with each placeholder shown as [Label], so no field names appear. */
const replyWords = (reply) => String(reply || "").replace(/\{([^}]+)\}/g, (_, path) => `[${factLabel(path.trim())}]`);

function renderEditor() {
  const pane = $("#editor-pane");
  const d = state.draft;
  if (!d) return void pane.replaceChildren(h("div", { class: "card empty" }, h("p", { text: "Choose a rule to edit, or create a new one." })));
  if (d.builtIn) return void pane.replaceChildren(builtInView(d));
  const description = h("textarea", { rows: 5, id: "rule-description", value: d.description || "", placeholder: "e.g. When a customer cannot renew a Special Medical Case permit, send it to Zayed Authority customer service and tell them the customer must submit a new application.", oninput: (e) => (d.description = e.target.value) });
  const ticket = h("textarea", { rows: 3, id: "rule-example", value: state.previewTicket, placeholder: "Paste a ticket (or just its application number) to preview the rule on live TAMM data", oninput: (e) => (state.previewTicket = e.target.value) });
  const status = h("span", { class: "status", role: "status" });
  const button = h("button", { type: "button", class: "primary", text: "Interpret and preview", onclick: () => reviewDraft(description, ticket, button, status) });
  pane.replaceChildren(
    h(
      "div",
      { class: "card editor" },
      h("h2", { text: d.id ? `Edit: ${d.name || "rule"}` : "New rule" }),
      d.id ? h("div", { class: "current-rule" }, h("span", { class: "muted small", text: "This rule now: " }), h("span", { text: ruleSentence(d) }), d.reply ? h("blockquote", { class: "reply small", text: replyWords(d.reply) }) : null) : null,
      h("p", { class: "hint", text: "Write the rule in your own words: when it applies, which team gets the ticket, and what to tell them. The local AI interprets it; the portal checks every part against real data and asks when something is unclear. Nothing is saved until you review the interpretation and the live preview." }),
      field(d.id ? "Describe the rule again in plain language (your words replace the rule above)" : "Describe the rule in plain language", description),
      field("Ticket for the live preview", ticket),
      h("div", { class: "row" }, button, status),
      h("div", { id: "editor-previews" }, state.described.map(describeCard)),
      d.id ? h("div", { class: "row" }, deleteButton(d.id)) : null,
    ),
  );
}

function builtInView(rule) {
  return h(
    "div",
    { class: "card editor built-in" },
    h("h2", { text: rule.name }),
    h("p", { text: rule.description }),
    h("blockquote", { class: "reply small", text: rule.reply }),
    h("p", { class: "hint", text: "This rule is built in. It is always checked after every other rule and cannot be edited, turned off or deleted." }),
  );
}

async function reviewDraft(description, ticket, button, status) {
  const text = description.value.trim();
  const example = ticket.value.trim();
  if (!text || !example) return void (status.textContent = "Enter a description and a ticket for the live preview.");
  button.disabled = true;
  status.replaceChildren(h("span", { class: "spinner" }), "Fetching live data for the ticket…");
  try {
    const run = { ...(await api("POST", "/api/check", { ticket: example })), runId: ++runCounter };
    status.replaceChildren(h("span", { class: "spinner" }), "Interpreting your description with the local AI…");
    const out = await api("POST", "/api/describe", { description: text, facts: run.facts });
    const preview = { id: ++describeCounter, description: text, ticket: example, targetId: state.draft.id, output: out.output, confirmed: {}, run, result: { rule: out.rule, questions: out.questions, notes: out.notes }, test: null };
    state.described = [preview];
    await testDescribed(preview);
    redrawDescribed();
    status.textContent = "Review the interpretation and the live preview below.";
  } catch (err) {
    status.textContent = err.message;
  } finally {
    button.disabled = false;
  }
}

function field(label, control) {
  return h("label", { class: "field" }, h("span", { text: label }), control);
}

function deleteButton(id) {
  let armed = false;
  const button = h("button", {
    type: "button",
    class: "danger",
    text: "Delete rule",
    onclick: async () => {
      if (!armed) {
        armed = true;
        button.textContent = "Click again to delete";
        setTimeout(() => ((armed = false), (button.textContent = "Delete rule")), deleteConfirmMs);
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

/** The run as a Check-style object, so the Check tab's tables and source links can render it. */
function runAsCheck(run) {
  return { lookups: run.lookups, skipped: run.skipped, facts: run.facts, factSources: run.factSources };
}

function notify(message) {
  const el = h("div", { class: "toast info", text: message });
  document.body.append(el);
  setTimeout(() => el.remove(), deleteConfirmMs);
}

/* ----- Interpretation, clarifications and live preview ----- */

let describeCounter = 0;

function redrawDescribed() {
  const box = $("#editor-previews");
  if (box) box.replaceChildren(...state.described.map(describeCard));
}

/** Runs the interpreted conditions on the ticket's fetched data, so each shows what was found. */
async function testDescribed(preview) {
  const rule = preview.result.rule;
  if (!rule.conditions.length) return void (preview.test = null);
  try {
    const res = await api("POST", "/api/rules/evaluate", { rule, issueType: preview.run.read?.issueType || rule.issueType, facts: preview.run.facts });
    preview.test = res.results[0];
  } catch (err) {
    preview.test = { error: err.message };
  }
}

/** Re-checks the interpretation after the owner answered a clarification (code only, no model call). */
async function recheckDescribed(preview) {
  try {
    preview.result = await api("POST", "/api/describe/check", { description: preview.description, output: preview.output, facts: preview.run.facts, confirmed: preview.confirmed });
    await testDescribed(preview);
  } catch (err) {
    flashError(err.message);
  }
  redrawDescribed();
}

function describeCard(p) {
  const { rule, questions, notes } = p.result;
  const previewOk = p.test && !p.test.error && p.test.status !== "could-not-check";
  const canSave = !questions.length && rule.conditions.length && rule.team && previewOk && p.state !== "added";
  const why = questions.length ? "Answer the clarifications first" : !previewOk ? "The live preview needs evidence for every part of the rule" : "";
  return h(
    "div",
    { class: `described ${questions.length ? "open-questions" : "ready"} ${p.state || ""}`, "data-preview": p.id },
    h("div", { class: "row between" }, h("span", {}, badge("How the portal reads your description", "ai"), " ", h("strong", { text: rule.name })), p.state === "added" ? badge("saved", "ok") : questions.length ? badge(`${questions.length} clarification${questions.length > 1 ? "s" : ""} needed`, "warn") : badge("ready to save", "ok")),
    h("blockquote", { class: "said", text: `“${p.description}”` }),
    h("p", { class: "interpretation", text: ruleSentence(rule) }),
    rule.reply ? h("div", { class: "small" }, h("span", { class: "muted", text: "Reply for the agent:" }), h("blockquote", { class: "reply small", text: replyWords(rule.reply) })) : null,
    notes?.length ? h("ul", { class: "notes small muted" }, notes.map((n) => h("li", { text: friendlyQuestion(n) }))) : null,
    questions.length ? h("div", { class: "questions" }, h("h4", { text: "Please clarify" }), questions.map((q) => questionBox(p, q))) : null,
    p.test ? describedTest(p) : null,
    h("div", { class: "row" }, h("button", { type: "button", class: "primary small", text: p.state === "added" ? "Saved" : p.targetId ? "Save changes" : "Save rule", disabled: !canSave, title: why, onclick: () => addDescribed(p) }), why && p.state !== "added" ? h("span", { class: "muted small", text: why }) : null),
  );
}

/** A clarification in words. Team, issue type and yes/no questions have plain answers; anything else is answered by rewording. */
function questionBox(p, q) {
  const answer = (fn) => () => (fn(), recheckDescribed(p));
  const box = h("div", { class: "question" }, h("p", { class: "qtext", text: friendlyQuestion(q.text) }));
  if ((q.kind === "team" || q.kind === "issueType") && q.options.length) {
    box.append(h("div", { class: "row" }, q.options.map((o) => h("button", { type: "button", class: "small", text: o === "any" ? "Any issue type" : o, onclick: answer(() => ((p.output[q.kind] = o), (p.confirmed[q.kind] = true))) }))));
    return box;
  }
  if (q.kind === "polarity" && q.index !== null && q.index !== undefined) {
    const pick = (op) => answer(() => (p.output.conditions = p.output.conditions.map((x, i) => (i === q.index ? { ...x, op, value: "", confirmed: true } : x))));
    const label = factLabel(q.condition.fact);
    box.append(h("div", { class: "row" }, h("button", { type: "button", class: "small", text: `${label}: yes`, onclick: pick("isTrue") }), h("button", { type: "button", class: "small", text: `${label}: no`, onclick: pick("isFalse") })));
  }
  if (q.kind === "fact" && q.index !== null && q.index !== undefined && q.options.length) {
    const pick = (fact) => answer(() => (p.output.conditions = p.output.conditions.map((x, i) => (i === q.index ? { ...x, fact, confirmed: true } : x))));
    box.append(h("div", { class: "row" }, q.options.map((fact) => h("button", { type: "button", class: "small", text: factLabel(fact), onclick: pick(fact) }))));
  }
  box.append(h("p", { class: "hint small", text: "Or reword this part of the description above and choose Interpret and preview again." }));
  return box;
}

function describedTest(p) {
  if (p.test.error) return h("div", { class: "card error", text: p.test.error });
  const kind = p.test.status === "matched" ? "ok" : p.test.status === "could-not-check" ? "warn" : "muted";
  const verdict = { matched: "This ticket would match the rule.", "not-matched": "This ticket would not match the rule.", "could-not-check": "Some evidence is missing, so the rule cannot be checked on this ticket. Nothing is inferred from a lookup that failed." }[p.test.status];
  return h("div", { class: "describe-test" }, h("h4", {}, "Live preview on the fetched data ", badge(ruleStatusLabels[p.test.status], kind)), h("p", { class: "small", text: verdict }), conditionsTable(runAsCheck(p.run), p.test.conditions, p.run.runId));
}

/** Server messages name fields and tests by path; show their labels instead. */
function friendlyQuestion(text) {
  return String(text)
    .replace(/\b(?:request|permit|pod|vehicle)\.[\w.]+\b/g, (path) => factLabel(path))
    .replace(/\b(?:isTrue|isFalse|equals|notEquals|greaterThan|lessThan|atLeast|atMost|dateBeforeToday|dateOnOrAfterToday)\b/g, (op) => opByName.get(op)?.label || op);
}

async function addDescribed(p) {
  try {
    const saved = await api("POST", "/api/describe/save", { description: p.description, output: p.output, confirmed: p.confirmed, ticket: p.ticket, id: p.targetId });
    p.state = "added";
    await loadRules();
    state.selectedId = saved.rule.id;
    state.draft = structuredClone(saved.rule);
    renderRuleList();
    renderEditor();
    notify(`Saved "${saved.rule.name}".`);
  } catch (err) {
    flashError(err.message);
  }
  redrawDescribed();
}

/* ---------- mock data mode ---------- */

async function loadMode() {
  try {
    state.mode = (await api("GET", "/api/mode")).mode === "mock" ? "mock" : "real";
  } catch {
    state.mode = "real";
  }
  await showMode();
}

async function showMode() {
  const mock = state.mode === "mock";
  $("#mock-toggle").checked = mock;
  $("#mock-banner").hidden = !mock;
  document.body.classList.toggle("mock", mock);
  if (mock && !state.scenarios.length) state.scenarios = (await api("GET", "/api/mock/scenarios").catch(() => ({ scenarios: [] }))).scenarios || [];
  renderScenarios();
}

async function setMode(mock) {
  try {
    state.mode = (await api("POST", "/api/mode", { mode: mock ? "mock" : "real" })).mode;
  } catch (err) {
    flashError(err.message);
  }
  clearCheck();
  await showMode();
  await loadEnvironment();
  await loadCatalog();
}

function clearCheck() {
  $("#check-out").replaceChildren();
  $("#check-status").textContent = "";
}

/* ---------- Staging / Production ---------- */

const environmentNames = { staging: "Staging", production: "PRODUCTION", mock: "mock data" };

/** Which environment answered a check: recorded by the server on every result. */
function environmentTag(environment) {
  if (environment !== "staging" && environment !== "production") return null;
  return h("p", { class: `env-tag ${environment}`, text: `Answered by: ${environmentNames[environment]} TAMM` });
}

async function loadEnvironment() {
  try {
    state.env = await api("GET", "/api/environment");
  } catch (err) {
    flashError(err.message);
  }
  showEnvironment();
}

function showEnvironment() {
  const { environment, mock, message } = state.env;
  const production = environment === "production";
  for (const button of document.querySelectorAll("[data-env]")) button.setAttribute("aria-pressed", String(button.dataset.env === environment));
  $("#env-badge").hidden = !production;
  $("#production-banner").hidden = !production || mock;
  $("#env-missing").hidden = !message || mock;
  $("#env-missing").textContent = message || "";
  document.body.classList.toggle("production", production);
}

/** Opens the in-page confirmation; resolves true only when the owner confirms production. */
function confirmProduction() {
  const dialog = $("#env-confirm");
  return new Promise((resolve) => {
    const done = (ok) => {
      dialog.oncancel = null;
      if (dialog.open) dialog.close();
      resolve(ok);
    };
    $("#env-confirm-yes").onclick = () => done(true);
    $("#env-confirm-no").onclick = () => done(false);
    dialog.oncancel = () => done(false);
    dialog.showModal();
    $("#env-confirm-no").focus();
  });
}

async function setEnvironment(next) {
  if (next === state.env.environment) return;
  if (next === "production" && !(await confirmProduction())) return;
  try {
    state.env = await api("POST", "/api/environment", { environment: next, confirm: next === "production" });
  } catch (err) {
    flashError(err.message);
  }
  clearCheck();
  showEnvironment();
  await loadCatalog();
}

/** Sample tickets, one per scenario; picking one fills the ticket and checks it. Shown in mock mode only. */
function renderScenarios() {
  const box = $("#scenarios");
  box.hidden = state.mode !== "mock" || !state.scenarios.length;
  box.replaceChildren(
    h("h3", { text: "Sample tickets (mock data)" }),
    h("p", { class: "hint", text: "Each one is an invented customer. Pick one to fill the ticket and check it." }),
    h(
      "div",
      { class: "scenario-list" },
      ...state.scenarios.map((s) =>
        h("button", { type: "button", class: "scenario", title: s.summary, onclick: () => pickScenario(s) }, h("strong", { text: s.title }), h("span", { class: "muted small", text: `Expected: ${s.expect.team}` })),
      ),
    ),
  );
}

function pickScenario(scenario) {
  $("#ticket").value = scenario.ticket;
  for (const button of document.querySelectorAll(".scenario")) button.classList.toggle("selected", button.title === scenario.summary);
  checkTicket();
}

async function loadSampleRules() {
  const status = $("#samples-status");
  try {
    const out = await api("POST", "/api/rules/samples");
    status.textContent = out.added.length ? `Added ${out.added.length} sample rule(s).` : "All sample rules are already there.";
    await loadRules();
  } catch (err) {
    flashError(err.message);
  }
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
  $("#load-samples").addEventListener("click", loadSampleRules);
  $("#mock-toggle").addEventListener("change", (e) => setMode(e.target.checked));
  for (const button of document.querySelectorAll("[data-env]")) button.addEventListener("click", () => setEnvironment(button.dataset.env));
  await loadMode();
  await loadEnvironment();
  await loadCatalog();
  await loadRules().catch((err) => flashError(err.message));
  renderEditor();
}

start();
