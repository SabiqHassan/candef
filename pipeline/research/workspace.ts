/**
 * The owner's review workspace (docs/REVIEW_WORKSPACE.md): one self-contained HTML page listing
 * every proposed record as a review unit, with its citations, checks and approve / reject controls.
 * Decisions stay in the browser until the owner exports them; only `candef apply-decisions`, run by
 * the owner in their own terminal, writes anything to research/. Building the page is read-only.
 */
import { resolve } from "node:path";
import type { Agreement, Corpus, Evidence } from "../../src/domain/schema/corpus";
import { PREDICATE_LABEL } from "../compile/compile";
import { FactIndex } from "../compile/facts";
import { CHECK_LABEL, type Check, type CheckedRecord } from "./check/check";
import { citer } from "./check/claims";
import type { CheckFile } from "./check/run";
import { reviewUnits, workspaceFingerprint, type ReviewUnit } from "./decisions";
import { govCheckHtml, readGovCheck } from "./govCheck";
import { loadResearchCorpus } from "./load";
import { type OwnerRecord, ownerRecords } from "./records";
import { esc, evidenceLister, items, needlesFor, participant, roundNeedles } from "./report";
import { programOf, summaryOf } from "./workspaceSummary";

/**
 * A short list for one sitting: only these records are shown, each with the preparer's
 * recommendation. A recommendation is never a decision: nothing is marked until the owner clicks.
 */
export interface WorkspaceShortlist {
  title: string;
  /** Record ID to the reason approving it is recommended; null = shown without a recommendation. */
  records: Record<string, string | null>;
}

/** A value written out in full for checking (no truncation: the owner reviews the exact value). */
function show(value: unknown): string {
  if (value === null || value === undefined) return `<i>none</i>`;
  if (typeof value !== "object") return esc(value);
  if (Array.isArray(value)) return value.map(show).join(", ");
  return `<dl class="kv">${Object.entries(value)
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .map(([k, v]) => `<dt>${esc(k)}</dt><dd>${show(v)}</dd>`)
    .join("")}</dl>`;
}

const FAMILY: Record<Agreement["family"], string> = {
  procurement: "Procurement contract",
  grant_contribution: "Grant or contribution",
  other_transfer: "Other transfer payment",
  partnership: "Partnership",
};

interface Claim {
  title: string;
  body: string;
  evidence: Evidence[];
  /** Texts the saved copy should contain. */
  needles?: string[];
}

function claimOf(
  { kind, record }: OwnerRecord,
  facts: FactIndex,
  name: (id: string) => string,
): Claim {
  const { evidence } = record;
  switch (kind) {
    case "assertion": {
      const current = facts.fact(record.subjectId, record.predicate);
      const now =
        current.state === "verified"
          ? show(current.value)
          : `<i>nothing (${esc(current.state.replace("_", " "))})</i>`;
      const interpretation =
        record.epistemic === "analyst_interpretation"
          ? ' <span class="tag">Analyst interpretation</span>'
          : "";
      const replaces = record.supersedes
        ? ` · replaces <code>${esc(record.supersedes)}</code>`
        : "";
      return {
        title: `${PREDICATE_LABEL[record.predicate] ?? record.predicate}${interpretation}`,
        body: `<div class="value">${show(record.value)}</div><p class="muted">Currently published: ${now}${replaces}</p>`,
        evidence,
        needles: needlesFor(record.value),
      };
    }
    case "round": {
      const disclosures = record.disclosures.map(
        (d) =>
          `${esc(d.date)}, ${esc(d.kind)}: <b>${esc(d.amount.asStated)}</b> (${esc(d.amount.currency)}, ${esc(d.amountBasis)})`,
      );
      const participants = record.participations.map(
        (p) => participant(p) + (p.investorId ? ` → ${esc(name(p.investorId))}` : ""),
      );
      return {
        title: `Financing round: ${esc(record.roundLabelAsStated ?? record.stage ?? "unlabelled")} (${esc(record.eventState)})`,
        body: `<p class="muted">Approving or rejecting the round includes its disclosures and participants.</p><h4>Disclosures</h4><ul>${items(disclosures)}</ul><h4>Participants</h4><ul>${items(participants)}</ul>`,
        evidence,
        needles: roundNeedles(record),
      };
    }
    case "agreement": {
      const program = programOf(record);
      const source = record.sourceClassification;
      const parties = record.parties.map(
        (p) =>
          `${esc(p.role)}: ${esc(p.reportedName)} → ${esc(name(p.orgId))} (${esc(p.evidenceStrength.replace(/_/g, " "))})`,
      );
      const rows = record.disclosureRows.map(
        (row) =>
          `${esc(row.reportingPeriod)} ${esc(row.instrument)}: total <b>${esc(row.totalValue ?? "not stated")}</b>${row.amendmentValue ? ` (change ${esc(row.amendmentValue)})` : ""}`,
      );
      return {
        title: `${FAMILY[record.family]}: ${esc(record.title)}`,
        body: `${program ? `<p>Program: <b>${esc(program)}</b></p>` : ""}${source ? `<p>Source classification: <b>${esc(source.label)}</b> (${esc(source.code)}). This is not a grant, contribution or purchase; the value is a stated agreement amount, not a confirmed payment.</p>` : ""}<h4>Parties</h4><ul>${items(parties)}</ul><h4>Disclosure rows (cumulative, ${esc(record.currency)})</h4><ul>${items(rows)}</ul>`,
        evidence,
      };
    }
    case "acquisition":
      return {
        title: `Acquisition: ${esc(name(record.targetId))} by ${esc(name(record.acquirerId))}`,
        body: `<div class="value">${show({ history: record.history, consideration: record.consideration })}</div>`,
        evidence,
      };
  }
}

const STYLE = `
:root{color-scheme:light dark;--bg:#fff;--fg:#1b2430;--muted:#5b6672;--line:#d7dde4;--card:#f6f8fa;--ok:#1d6b35;--bad:#a8231c;--warn:#8a5a00;--accent:#1f5fbf}
@media (prefers-color-scheme:dark){:root{--bg:#11161c;--fg:#e3e8ee;--muted:#9aa5b1;--line:#2c3540;--card:#18202a;--ok:#5fc27e;--bad:#f07a72;--warn:#e0b25a;--accent:#7fb0ff}}
*{box-sizing:border-box}body{font:14px/1.5 system-ui,sans-serif;margin:0;background:var(--bg);color:var(--fg)}
header.top{position:sticky;top:0;z-index:2;background:var(--bg);border-bottom:1px solid var(--line);padding:12px 16px}
header.top h1{font-size:18px;margin:0 0 6px}.bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.bar select,.bar input,.bar button{font:inherit;padding:6px 10px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--fg)}
.bar button.primary{background:var(--accent);color:#fff;border-color:var(--accent)}
main{max-width:1100px;margin:0 auto;padding:16px}
.warning{border:1px solid var(--warn);border-radius:8px;padding:10px 12px;margin:12px 0}
h2{font-size:17px;margin:28px 0 8px;border-bottom:1px solid var(--line);padding-bottom:4px}
section.unit{border:1px solid var(--line);border-radius:8px;padding:12px 14px;margin:10px 0;background:var(--card);content-visibility:auto;contain-intrinsic-size:auto 420px}
section.unit[data-state=approve]{border-left:4px solid var(--ok)}section.unit[data-state=reject]{border-left:4px solid var(--bad)}
section.unit h3{font-size:15px;margin:0 0 4px}h4{font-size:13px;margin:10px 0 2px}
.muted{color:var(--muted)}.ok{color:var(--ok)}.bad{color:var(--bad);font-weight:600}.warn{color:var(--warn)}
.tag{font-size:11px;border:1px solid var(--line);border-radius:3px;padding:0 4px;color:var(--muted)}
code{font:12px ui-monospace,monospace}.value{margin:6px 0}.kv{display:grid;grid-template-columns:max-content 1fr;gap:2px 10px;margin:0}.kv dt{color:var(--muted)}.kv dd{margin:0}
.ev{margin:4px 0;padding-left:18px}.ev a{color:var(--accent)}
fieldset{border:0;padding:0;margin:10px 0 0;display:flex;flex-wrap:wrap;gap:14px;align-items:center}
fieldset label{display:inline-flex;gap:6px;align-items:center;min-height:32px}
textarea{width:100%;font:inherit;min-height:56px;margin-top:6px;padding:6px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg)}
.verify{margin:6px 0 8px;padding:8px 10px;border-left:4px solid var(--accent);background:var(--bg);font-size:14px}.opened{font-size:12px}[hidden]{display:none!important}
.rowcheck{margin:8px 0;padding:8px 10px;border:1px dashed var(--line);border-radius:6px}.rowcheck h4{margin:0 0 4px}.rowtable{border-collapse:collapse;font-size:12px;width:100%}.rowtable th,.rowtable td{border:1px solid var(--line);padding:2px 6px;text-align:left;vertical-align:top}
`;

/** Runs in the owner's browser. Decisions live in localStorage until exported; nothing is sent anywhere. */
const SCRIPT = String.raw`
(() => {
  const meta = JSON.parse(document.getElementById("ws-meta").textContent);
  const key = "candef-ws-" + meta.fingerprint;
  let state = {};
  try { state = JSON.parse(localStorage.getItem(key) || "{}"); } catch (e) { state = {}; }
  const save = () => { try { localStorage.setItem(key, JSON.stringify(state)); } catch (e) {} };
  const units = [...document.querySelectorAll("section.unit")];
  const byId = new Map(units.map((u) => [u.dataset.id, u]));

  // Saved and imported decisions can come from an earlier check, which drew another audit sample. An
  // audit card asks "correct or wrong", the others "approve or reject": what the card does not ask is
  // turned into its answer or left open. An "approve" never becomes an audit answer.
  function fitting(u, decision) {
    const turned = u.dataset.section === "audit" ? { reject: "wrong" } : { confirm: "approve", wrong: "reject" };
    const value = turned[decision] || decision;
    const asked = [...u.querySelectorAll("input[type=radio]")].some((r) => r.value === value && !r.disabled);
    return asked ? value : undefined;
  }
  for (const u of units) {
    const s = state[u.dataset.id];
    if (s && s.decision) s.decision = fitting(u, s.decision);
  }

  function render(u) {
    const s = state[u.dataset.id] || {};
    u.dataset.state = s.decision || "";
    for (const r of u.querySelectorAll("input[type=radio]")) r.checked = r.value === (s.decision || "skip");
    const reason = u.querySelector("textarea");
    reason.hidden = s.decision !== "reject" && s.decision !== "wrong";
    if (reason.value !== (s.reason || "")) reason.value = s.reason || "";
    u.querySelector(".opened").textContent = s.opened ? "Source opened" : "Source not opened yet";
  }
  function progress() {
    const d = Object.values(state);
    const a = d.filter((x) => x.decision === "approve" || x.decision === "confirm").length;
    const r = d.filter((x) => x.decision === "reject" || x.decision === "wrong").length;
    document.getElementById("progress").textContent =
      a + " approve · " + r + " reject · " + (units.length - a - r) + " undecided of " + units.length;
  }
  // Search text is lower-cased once per unit, on first use: rebuilding it for every unit on every
  // keystroke cost seconds at a few thousand claims.
  const haystack = new Array(units.length);
  const text = (i) => (haystack[i] ??= units[i].textContent.toLowerCase());
  const headings = [...document.querySelectorAll("h2[data-org]")];
  function filter() {
    const org = document.getElementById("f-org").value;
    const st = document.getElementById("f-state").value;
    const q = document.getElementById("f-q").value.trim().toLowerCase();
    const shownOrgs = new Set();
    units.forEach((u, i) => {
      const s = (state[u.dataset.id] || {}).decision || "undecided";
      const hide = !!((org && u.dataset.org !== org) || (st && st !== s) || (q && !text(i).includes(q)));
      if (u.hidden !== hide) u.hidden = hide;
      if (!hide) shownOrgs.add(u.dataset.org);
    });
    for (const h of headings) {
      const hide = !shownOrgs.has(h.dataset.org);
      if (h.hidden !== hide) h.hidden = hide;
    }
  }
  // One listener per kind of event on the page, not four per claim: the workspace can hold
  // thousands of claims. Each handler finds the claim the event came from.
  const unitOf = (e) => e.target.closest && e.target.closest("section.unit");
  const noteOpened = (e) => {
    const u = unitOf(e);
    if (u && e.target.closest(".ev a")) { (state[u.dataset.id] = state[u.dataset.id] || {}).opened = true; save(); render(u); }
  };
  const main = document.querySelector("main");
  main.addEventListener("change", (e) => {
    const u = unitOf(e); if (!u) return;
    const s = (state[u.dataset.id] = state[u.dataset.id] || {});
    if (e.target.type === "radio") s.decision = e.target.value === "skip" ? undefined : e.target.value;
    if (e.target.tagName === "TEXTAREA") s.reason = e.target.value;
    save(); render(u); progress();
  });
  main.addEventListener("input", (e) => {
    const u = unitOf(e);
    if (u && e.target.tagName === "TEXTAREA") { (state[u.dataset.id] = state[u.dataset.id] || {}).reason = e.target.value; save(); }
  });
  // Opening any source or capture link counts as having looked at the evidence.
  main.addEventListener("click", noteOpened);
  main.addEventListener("auxclick", noteOpened);
  // Only claims with a saved decision differ from the page as generated.
  for (const u of units) if (state[u.dataset.id]) render(u);
  document.getElementById("f-org").addEventListener("input", filter);
  document.getElementById("f-state").addEventListener("input", filter);
  let searching = 0;
  document.getElementById("f-q").addEventListener("input", () => { clearTimeout(searching); searching = setTimeout(filter, 120); });

  // Short list only: one click by the owner marks every still-undecided recommended claim. It does
  // not count as opening a source, so apply-decisions still asks about those.
  const accept = document.getElementById("accept");
  if (accept) accept.addEventListener("click", () => {
    for (const u of units) {
      const s = (state[u.dataset.id] = state[u.dataset.id] || {});
      if (u.dataset.recommend === "approve" && !s.decision) { s.decision = "approve"; render(u); }
    }
    save(); progress(); filter();
  });
  document.getElementById("export").addEventListener("click", () => {
    const decisions = [];
    const missing = [];
    for (const u of units) {
      const s = state[u.dataset.id];
      if (!s || !s.decision) continue;
      if ((s.decision === "reject" || s.decision === "wrong") && !(s.reason || "").trim()) { missing.push(u); continue; }
      decisions.push({
        id: u.dataset.id, kind: u.dataset.kind, hash: u.dataset.hash, decision: s.decision,
        ...(s.decision === "reject" || s.decision === "wrong" ? { reason: s.reason.trim().slice(0, 500) } : {}),
        sourceOpened: !!s.opened,
      });
    }
    if (missing.length) {
      alert(missing.length + " rejection(s) have no reason. Add a reason before exporting.");
      missing[0].scrollIntoView({ block: "center" }); missing[0].querySelector("textarea").focus();
      return;
    }
    const base = { format: "candef-review-decisions",
      workspace: { fingerprint: meta.fingerprint, generatedAt: meta.generatedAt },
      exportedAt: new Date().toISOString() };
    // With a tiers batch (version 2), audit verdicts travel separately from decisions.
    const file = meta.batch
      ? { ...base, version: 2, tiers: { batch: meta.batch },
          decisions: decisions.filter((d) => byId.get(d.id).dataset.section !== "audit"),
          audit: decisions.filter((d) => byId.get(d.id).dataset.section === "audit").map((d) => ({
            id: d.id, hash: d.hash, verdict: d.decision,
            ...(d.reason ? { reason: d.reason } : {}), sourceOpened: d.sourceOpened })) }
      : { ...base, version: 1, decisions };
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }));
    a.download = "candef-decisions-" + meta.generatedAt + ".json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  document.getElementById("import").addEventListener("change", async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const file = JSON.parse(await f.text());
      let restored = 0, changed = 0;
      const audit = (file.audit || []).map((x) => ({ id: x.id, hash: x.hash, decision: x.verdict, reason: x.reason, sourceOpened: x.sourceOpened }));
      for (const d of [...(file.decisions || []), ...audit]) {
        const u = byId.get(d.id);
        if (!u || u.dataset.hash !== d.hash) { changed++; continue; }
        state[d.id] = { decision: fitting(u, d.decision), reason: d.reason, opened: d.sourceOpened };
        render(u); restored++;
      }
      save(); progress(); filter();
      alert(restored + " decision(s) restored; " + changed + " skipped because the record changed or is no longer proposed.");
    } catch (err) { alert("That file could not be read as a decisions file."); }
    e.target.value = "";
  });
  progress();
})();
`;

/** Department names for row locators, from recorded tbs-owner-org identifiers (display only). */
function departmentNames(corpus: Corpus, name: (id: string) => string) {
  const names = new Map<string, string>();
  for (const a of corpus.assertions) {
    const v = a.value as { system?: string; value?: string } | null;
    if (a.predicate === "registry_id" && v?.system === "tbs-owner-org" && v.value)
      names.set(v.value, name(a.subjectId));
  }
  return (code: string) => names.get(code);
}

const RESULT_CLASS: Record<Check["result"], string> = {
  pass: "ok",
  waived: "ok",
  needs_you: "warn",
  unanswered: "warn",
  fix_first: "bad",
};
const RESULT_WORD: Record<Check["result"], string> = {
  pass: "passed",
  waived: "not needed",
  needs_you: "look at this",
  unanswered: "still open",
  fix_first: "failed",
};

/** What the check found, shown on a unit of the check's page. */
function checkHtml({ checks, dependsOn }: CheckedRecord): string {
  const lines = checks.map(
    (c) =>
      `<b>${esc(CHECK_LABEL[c.check])}</b>: <span class="${RESULT_CLASS[c.result]}">${RESULT_WORD[c.result]}</span>. ${esc(c.reason)}`,
  );
  const anchors = dependsOn.map((d) => `<code>${esc(d)}</code>`).join(", ");
  return `<div class="rowcheck"><h4>The check</h4><ul>${items(lines)}</ul>${anchors && `<p class="muted">Approved only together with ${anchors}.</p>`}</div>`;
}

/** The recommendation at the top of a unit on the check's page. */
function adviceHtml({ result, recommended, reason }: CheckedRecord, audited: boolean): string {
  if (audited)
    return `<p class="verify"><b>Audit.</b> Code says this record is right. Open its source and see for yourself.</p>`;
  const lead = {
    passes: "Passes: accept.",
    needs_you: recommended ? "Needs you. Recommended: approve." : "Needs you: read this one.",
    fix_first: "Fix first: cannot be approved here.",
  }[result];
  return `<p class="verify"><b>${lead}</b> ${esc(reason)}</p>`;
}

/** The parts of the check's page, in the order the owner works through them. */
const CHECK_SECTIONS = [
  {
    id: "audit",
    title: "Audit: check these yourself",
    help: "Drawn by the batch itself from the records that passed. Open each source and compare. One wrong record refuses every record that passed.",
  },
  {
    id: "needs_you",
    title: "Needs you",
    help: "Your decision by nature, or a check that a person has to settle.",
  },
  {
    id: "passes",
    title: "Passes",
    help: "Every check passed. They are accepted only if the whole audit is correct.",
  },
  {
    id: "fix_first",
    title: "Fix first",
    help: "Homework for Claude, not a question for you. You can reject one; none can be approved.",
  },
];

const radio = (id: string, value: string, label: string, state = "") =>
  `<label><input type="radio" name="d-${esc(id)}" value="${value}"${state}> ${label}</label>`;

export function buildWorkspace(
  root: string,
  options: {
    today: string;
    cacheDir: string;
    /** Adds the check's results, and shows only the records it covered. */
    check?: CheckFile;
    shortlist?: WorkspaceShortlist;
  },
): string {
  const { today, check, shortlist } = options;
  const cacheDir = resolve(options.cacheDir);
  const { corpus, issues } = loadResearchCorpus(root);
  if (!corpus)
    throw new Error(
      `research/ does not load: ${issues.map((i) => `${i.file}: ${i.message}`).join("; ")}`,
    );
  const facts = new FactIndex(corpus, today);
  const orgName = new Map(corpus.organizations.map((o) => [o.id, o.name]));
  const name = (id: string) => orgName.get(id) ?? id;
  const evidence = evidenceLister(corpus, cacheDir, departmentNames(corpus, name));
  const records = new Map(ownerRecords(corpus).map((r) => [r.record.id, r]));

  const checked = new Map(check?.records.map((r) => [r.id, r]));
  const sampled = new Set(check?.audit);
  const sectionOf = (id: string) => (sampled.has(id) ? "audit" : checked.get(id)?.result);
  const cite = citer(corpus);
  let units = reviewUnits(corpus, today);
  if (shortlist) {
    const open = new Set(units.map((u) => u.id));
    const missing = Object.keys(shortlist.records).filter((id) => !open.has(id));
    if (missing.length) throw new Error(`not proposed records: ${missing.join(", ")}`);
    units = units.filter((u) => u.id in shortlist.records);
  }
  if (check) units = units.filter((u) => checked.has(u.id));
  const recommended = (u: ReviewUnit) =>
    check
      ? !sampled.has(u.id) && checked.get(u.id)!.recommended
      : u.approvable && shortlist?.records[u.id];
  const govCheck = readGovCheck(cacheDir);
  const fingerprint = workspaceFingerprint(units, today);
  const meta = JSON.stringify({
    fingerprint,
    generatedAt: today,
    ...(check ? { batch: check.batch } : {}),
  }).replace(/</g, "\\u003c");

  // Companies whose eligibility record says "excluded" are never published, so approving their
  // claims changes nothing the public sees: they go last and are marked, saving review time.
  const excluded = new Set(
    corpus.assertions
      .filter(
        (x) =>
          x.predicate === "eligibility" &&
          (x.value as { decision?: string } | null)?.decision === "excluded",
      )
      .map((x) => x.subjectId),
  );
  const orgs = [...new Set(units.map((u) => u.orgId))].sort(
    (a, b) => Number(excluded.has(a)) - Number(excluded.has(b)) || name(a).localeCompare(name(b)),
  );

  const unitHtml = (u: ReviewUnit) => {
    const id = esc(u.id);
    const record = records.get(u.id)!;
    const claim = claimOf(record, facts, name);
    const reason = recommended(u);
    const section = sectionOf(u.id);
    const result = checked.get(u.id);
    const approvable = u.approvable && result?.result !== "fix_first";
    // Datasets are cited as one huge file: these links open the cited rows themselves.
    const rows = result ? record.record.evidence.map(cite).filter((c) => c.row) : [];
    const advice = result
      ? adviceHtml(result, sampled.has(u.id))
      : reason
        ? `<p class="verify"><b>Recommended: approve.</b> ${esc(reason)}</p>`
        : "";
    return `<section class="unit" data-id="${id}" data-kind="${esc(u.kind)}" data-hash="${esc(u.hash)}" data-org="${esc(u.orgId)}"${reason ? ` data-recommend="approve"` : ""}${section ? ` data-section="${section}"` : ""}>
<h3>${claim.title}</h3><p class="verify"><b>You are verifying:</b> ${esc(summaryOf(record, corpus, name))}</p>${claim.body}
${advice}
<h4>Evidence</h4>${evidence(claim.evidence, claim.needles)}${u.kind === "agreement" ? govCheckHtml(govCheck, u.id) : ""}
<p>${u.approvable ? '<span class="ok">Evidence rule passes</span>' : '<span class="bad">Fails its evidence rule: it can be rejected, not approved</span>'} · <span class="opened muted">Source not opened yet</span> · <code>${id}</code></p>
${rows.length ? `<ul class="ev">${items(rows.map((c) => `<a href="${esc(c.url)}">${esc(c.text)}</a>`))}</ul>` : ""}${result ? checkHtml(result) : ""}
<fieldset><legend class="visually-hidden">Decision for ${id}</legend>
${
  section === "audit"
    ? `${radio(u.id, "confirm", "Correct: matches the source")}
${radio(u.id, "wrong", "Wrong")}`
    : `${radio(u.id, "approve", "Approve", approvable ? "" : " disabled")}
${radio(u.id, "reject", "Reject")}`
}
${radio(u.id, "skip", "Decide later", " checked")}</fieldset>
<textarea hidden maxlength="500" aria-label="Reason for rejecting ${id}" placeholder="Why is this claim wrong or unsupported? (required, kept with the record)"></textarea>
</section>`;
  };
  const byOrg = (list: ReviewUnit[]) =>
    orgs.flatMap((orgId) => {
      const own = list.filter((u) => u.orgId === orgId);
      if (!own.length) return [];
      const note = excluded.has(orgId)
        ? ' <small class="warn">Excluded from the dataset: approving these claims publishes nothing; review last</small>'
        : "";
      return [
        `<h2 data-org="${esc(orgId)}">${esc(name(orgId))} <small class="muted">${own.length} claim(s)</small>${note}</h2>`,
        ...own.map(unitHtml),
      ];
    });
  const body = check
    ? CHECK_SECTIONS.flatMap(({ id, title, help }) => {
        const own = units.filter((u) => sectionOf(u.id) === id);
        return [
          `<h2 class="section">${esc(title)} <small class="muted">${own.length}</small></h2><p class="muted">${esc(help)}</p>`,
          ...byOrg(own),
        ];
      })
    : byOrg(units);
  const accept = units.filter(recommended).length;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CANDEF review workspace ${esc(today)}</title><style>${STYLE}.visually-hidden{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}</style></head><body>
<header class="top"><h1>CANDEF review workspace, ${esc(today)}</h1>
<div class="bar"><label>Organization <select id="f-org"><option value="">All</option>${orgs.map((o) => `<option value="${esc(o)}">${esc(name(o))}</option>`).join("")}</select></label>
<label>Show <select id="f-state"><option value="">All claims</option><option value="undecided">Undecided</option><option value="approve">Marked approve</option><option value="reject">Marked reject</option></select></label>
<input id="f-q" type="search" placeholder="Search claims" aria-label="Search claims">
<span id="progress" class="muted" role="status"></span>
${shortlist || check ? `<button id="accept" type="button">${check ? `Accept all ${accept} unflagged recommendations` : `Approve all ${accept} recommended`}</button>` : ""}<button id="export" class="primary" type="button">Export decisions</button>
<label>Resume from a file <input id="import" type="file" accept="application/json,.json"></label></div></header>
<main>${shortlist ? `<p class="warning"><b>${esc(shortlist.title)}</b> ${units.length} claim(s). Recommendations are the preparer's; nothing is approved until you mark it, export, and apply the file yourself.</p>` : ""}${check ? `<p class="warning"><b>Check of ${esc(check.scope.name)} (batch <code>${esc(check.batch.slice(0, 12))}</code>).</b> ${check.counts.passes} pass, ${check.counts.needs_you} need you, ${check.counts.fix_first} to fix first. Start with the ${check.audit.length} audit cards: an answer counts once you opened the source from its card.</p>` : ""}${check?.answerProblems.length ? `<details class="warning"><summary><b>${check.answerProblems.length} outside answer(s) could not be counted.</b> A disagreement may be among them.</summary><ul>${items(check.answerProblems.map(esc))}</ul></details>` : ""}<p class="warning"><b>Nothing here is approved yet.</b> Open each claim's source or capture and check the value at the locator. Export your decisions, then run <code>npm run candef -- apply-decisions &lt;file&gt;</code> in <b>your own terminal</b>. A decision for a record that changes after ${esc(today)} is refused at that step. ${units.length} proposed claim(s) across ${orgs.length} organization(s). Workspace <code>${fingerprint.slice(0, 12)}</code>.</p>
${body.join("\n")}</main>
<script type="application/json" id="ws-meta">${meta}</script><script>${SCRIPT}</script></body></html>`;
}
