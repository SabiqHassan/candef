import { Fragment, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useNavigationType, useSearchParams } from "react-router";
import { formatAmount } from "../../domain/format";
import type { SearchQuery } from "../../domain/leads/query";
import type { SiteLead, SiteLine } from "../../domain/leads/siteData";
import { expandQuery } from "../../domain/leads/rank";
import { recordUrl, ruleText } from "../../domain/leads/siteTypes";
import { TAG_IDS, TAG_LABELS } from "../../domain/leads/vocabulary";
import { listed, plural } from "../../ui/facts";
import { Page } from "../../ui/Page";
import { AskPanel } from "./AskPanel";
import { searchLeadsIn, sharedLeads, useLeads, type LeadsReady } from "./leadsData";
import {
  CHOICES,
  EMPTY_STATE,
  activeFilterCount,
  parseState,
  toParams,
  toQuery,
  type LeadsState,
} from "./leadsState";
import styles from "./leads.module.css";

const TITLE = "Leads from government data";
/** Tags that describe an ordinary supplier rather than a technology area are not offered as filters. */
const SUPPLIER_TAGS = [
  "construction_facilities",
  "logistics_supply",
  "food_hospitality",
  "professional_services",
];
const TOPIC_TAGS = TAG_IDS.filter((t) => !SUPPLIER_TAGS.includes(t));

const cad = (n: number) => formatAmount(n, "CAD");

export function LeadsPage() {
  const load = useLeads();
  return (
    <Page label={TITLE} className={styles.page}>
      <h1>{TITLE}</h1>
      {load.status === "loading" && <p role="status">Loading the leads…</p>}
      {load.status === "missing" && <p>This edition of CANDEF does not include the lead search.</p>}
      {load.status === "error" && <Failure message={load.message} />}
      {load.status === "ready" && <Workspace {...load} />}
    </Page>
  );
}

const Failure = ({ message }: { message: string }) => (
  <>
    <p role="alert">{message}</p>
    <p>
      <button type="button" className={styles.action} onClick={() => void sharedLeads()}>
        Try again
      </button>
    </p>
  </>
);

function Workspace({ first, data, rest }: LeadsReady) {
  const { meta, leads } = data;
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const state = useMemo(() => parseState(params), [params]);
  const set = (patch: Partial<LeadsState>, replace = true) =>
    setParams(toParams({ ...state, ...patch }), { replace });
  // Typing stays responsive: ranking runs on a deferred copy of the filters.
  // Keyed by the query itself, so opening a lead does not rank every company again.
  const queryKey = useDeferredValue(JSON.stringify(toQuery(state)));
  const complete = rest === "loaded";
  /** Null while a search needs leads that have not arrived: never a part of the answer. */
  const results = useMemo(() => {
    if (queryKey === "{}") return { total: meta.count, hits: first };
    return complete ? searchLeadsIn(data, JSON.parse(queryKey) as Partial<SearchQuery>) : null;
  }, [first, data, meta, complete, queryKey]);
  const selected = useMemo(
    () => leads.find((l) => l.key === state.selected),
    [leads, state.selected],
  );

  /** The address names a lead that is not among those on the first screen. */
  const awaited = !!state.selected && !selected && rest === "loading";
  const missing = state.selected && !selected ? "the lead in this link cannot be shown, and " : "";
  /** The search text when it holds nothing to look for ("the", "c++"), once typing has paused. */
  const settled = useSettled(state.q);
  const ignored = settled === state.q && !expandQuery(settled).size && settled.trim();

  const detailRef = useRef<HTMLDivElement>(null);
  // Opening a lead moves focus to its details (set in the click handler, used once).
  const focusNext = useRef(false);
  // Closing a lead returns to its row, so a phone reader keeps their place in the results.
  const lastKey = useRef(state.selected);
  // True while the open lead was opened from this page, so closing it is a step back in history.
  const opened = useRef(false);
  const shownKey = selected?.key ?? "";
  useEffect(() => {
    const detail = detailRef.current!;
    if (focusNext.current && shownKey) {
      detail.focus();
      focusNext.current = false;
    }
    const closed = lastKey.current;
    lastKey.current = shownKey;
    // Not when a lead that was still loading arrives while the visitor types elsewhere.
    if (document.activeElement?.matches("input, select, textarea")) return;
    if (shownKey) {
      // A lead starts at its first line. Beside the list its details scroll on their own; on a phone
      // they take the place of the list and the page scrolls to "Back to results", which is not
      // displayed on wide screens, so that nothing moves there.
      detail.scrollTop = 0;
      detail.querySelector("button")?.scrollIntoView();
    } else if (closed) {
      const row = document.querySelector<HTMLElement>(`[data-lead="${CSS.escape(closed)}"]`);
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: "center" });
    }
  }, [shownKey]);
  const openLead = (key: string) => {
    set({ selected: key }, opened.current && !!state.selected);
    focusNext.current = true;
    // Stepping from lead to lead replaces, so "Back to results" is one step.
    opened.current ||= !state.selected;
  };
  const closeLead = () => {
    if (opened.current) void navigate(-1);
    else set({ selected: "" });
    opened.current = false;
  };

  const count = meta.count.toLocaleString("en-CA");
  const waiting =
    rest === "loading" ? `Loading all ${count} leads to search them…` : "Not searched yet";

  return (
    <>
      {state.selected && !selected && complete && (
        <p className={styles.gone} role="status">
          The lead in this link is not in the current data. It may have been removed or renamed; try
          a search for its name.
        </p>
      )}
      <p className={styles.notice} role="note">
        <strong>{data.label}.</strong> These companies appear in federal grant and contract records
        with a plausible defence, security or space link. They are <b>not CANDEF companies</b>:
        nobody has researched or reviewed them, and a government payment does not show a customer
        relationship, an investment or a product.{" "}
        {meta.isDemo ? (
          <span className={styles.demo}>
            Fictional demonstration leads. No company here is real.
          </span>
        ) : (
          <>
            Grants and contracts only,{" "}
            {/^\d{4}-\d{2}-\d{2}$/.test(meta.dataDate)
              ? `as of ${meta.dataDate}`
              : "data release date not recorded"}
            . Dates are the first and last appearance in this data, not a founding date. Only
            companies with a clear link (tier A) are included: {count} of 269,109 read.
          </>
        )}
      </p>

      <AskPanel />

      <div className={styles.workspace}>
        <Filters
          state={state}
          set={(patch) => {
            // It closes the lead too, but the visitor stays at the filters.
            lastKey.current = "";
            set(patch);
          }}
        />
        <div className={styles.layout} data-detail={selected || awaited ? "open" : "closed"}>
          <section aria-labelledby="results-h" className={styles.results}>
            <h2 id="results-h" className={styles.resultsH}>
              <span aria-live="polite">
                {results ? countText(results.total, results.hits.length) : waiting}
              </span>
            </h2>
            {typeof rest === "object" && (
              <Failure
                message={`Only the first ${leads.length} of ${count} leads have loaded, so ${missing}search and filters do not work yet. ${rest.error}`}
              />
            )}
            {results && ignored && (
              <p className={styles.empty} role="status">
                “{ignored}” has no word to search for: it is too short, too common or only signs. It
                is left out of the search.
              </p>
            )}
            {results?.total === 0 && (
              <p className={styles.empty}>
                No lead matches. Remove a filter or try a related word (a search for “drone” also
                finds UAS and UAV).
              </p>
            )}
            {!!results?.total && (
              <ul className={styles.list}>
                {results.hits.map((lead) => (
                  <li key={lead.key}>
                    <button
                      type="button"
                      data-lead={lead.key}
                      className={styles.row}
                      aria-current={lead.key === state.selected || undefined}
                      onClick={() => openLead(lead.key)}
                    >
                      <span className={styles.name}>{lead.name}</span>
                      <span className="muted small">{where(lead)}</span>
                      <span className="soft small">
                        {lead.tierEvidence[0]
                          ? ruleText(lead.tierEvidence[0].rule)
                          : "Flagged by the AI judge"}
                      </span>
                      <span className="muted small">
                        {[
                          lead.firstDate && `First in the data ${lead.firstDate.slice(0, 7)}`,
                          lead.grantValue && `${cad(lead.grantValue)} in grants`,
                          lead.contractValue && `${cad(lead.contractValue)} in contracts`,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <div
            className={styles.detail}
            ref={detailRef}
            tabIndex={-1}
            role="region"
            aria-label={selected ? `Lead: ${selected.name}` : "Lead details"}
          >
            {selected ? (
              <LeadDetail
                key={selected.key}
                lead={selected}
                isDemo={meta.isDemo}
                onClose={closeLead}
              />
            ) : awaited ? (
              <p className={styles.empty} role="status">
                Loading this lead…
              </p>
            ) : (
              <p className={styles.empty}>Select a lead to see the government records behind it.</p>
            )}
          </div>
        </div>
      </div>
      <p className={styles.foot}>
        Source: {meta.sources.join("; ")}. Licence: {meta.licence}.
      </p>
    </>
  );
}

/** The text once it has not changed for a moment. */
function useSettled(text: string) {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(text), 600);
    return () => window.clearTimeout(timer);
  }, [text]);
  return settled;
}

// ---- Search and filters --------------------------------------------------------------------------

function Filters({ state, set }: { state: LeadsState; set: (patch: Partial<LeadsState>) => void }) {
  const [open, setOpen] = useState(false);
  // The search box keeps its own text so typing never waits for the URL: the router applies URL
  // changes in a transition, and a controlled box that waits for it can drop fast keystrokes.
  // The URL replaces the text only on back/forward (and when Clear is pressed, below).
  const navType = useNavigationType();
  const [text, setText] = useState(state.q);
  const [seenQ, setSeenQ] = useState(state.q);
  if (state.q !== seenQ) {
    setSeenQ(state.q);
    // Typing replaces the address; back/forward and the Leads link in the menu do not.
    if (navType !== "REPLACE") setText(state.q);
  }
  /** A changed filter closes the open lead. */
  const filter = (patch: Partial<LeadsState>) => set({ ...patch, selected: "" });
  const active = activeFilterCount(state);

  return (
    <form
      className={styles.controls}
      role="search"
      aria-label="Search leads"
      onSubmit={(e) => e.preventDefault()}
    >
      <label className={styles.searchLabel}>
        <span>Search leads</span>
        <input
          type="search"
          value={text}
          placeholder="drone, sonar, IDEaS, satellite"
          onChange={(e) => {
            setText(e.target.value);
            filter({ q: e.target.value });
          }}
          autoComplete="off"
        />
      </label>
      <button
        type="button"
        className={styles.toggle}
        aria-expanded={open}
        aria-controls="lead-filters"
        onClick={() => setOpen(!open)}
      >
        Filters{active > 0 && ` (${active})`}
      </button>
      <div id="lead-filters" className={styles.filterBody} data-open={open}>
        <div className={styles.filters}>
          {Object.entries(CHOICES).map(([field, { label, choices }]) => (
            <label key={field}>
              <span>{label}</span>
              <select
                value={state[field as keyof typeof CHOICES]}
                onChange={(e) => filter({ [field]: choices[e.target.selectedIndex]![0] })}
              >
                {choices.map(([value, name]) => (
                  <option key={value} value={value}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={state.firstGrantOnly}
              onChange={(e) => filter({ firstGrantOnly: e.target.checked })}
            />
            <span>One grant so far</span>
          </label>
        </div>
        <fieldset className={styles.tags}>
          <legend>Sector</legend>
          {TOPIC_TAGS.map((tag) => {
            const on = state.tags.includes(tag);
            const others = state.tags.filter((t) => t !== tag);
            return (
              <label key={tag} className={styles.tag}>
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() => filter({ tags: on ? others : [...others, tag] })}
                />
                <span>{TAG_LABELS[tag]}</span>
              </label>
            );
          })}
        </fieldset>
        <p className={`${styles.hint} muted small`}>
          Province is known only for grant recipients: contract-only vendors have no address in the
          data, so the province filter leaves them out.
          {(active > 0 || state.q) && (
            <>
              {" "}
              <button
                type="button"
                className={styles.link}
                onClick={() => {
                  setText("");
                  set(EMPTY_STATE);
                }}
              >
                Clear search and filters
              </button>
            </>
          )}
        </p>
      </div>
    </form>
  );
}

// ---- Texts ---------------------------------------------------------------------------------------

const countText = (total: number, shown: number) =>
  `${total.toLocaleString("en-CA")} ${total === 1 ? "lead" : "leads"}` +
  (total > shown ? `, best ${shown} shown` : "");

const where = ({ cities, provinces }: SiteLead) =>
  listed(cities[0], provinces.join(", ")) || "Location not in the data";

/** One entry per rule, with the (1-based) record numbers it fired on, in order. */
export function groupRules(evidence: SiteLead["tierEvidence"]) {
  const groups = new Map<string, number[]>();
  for (const { rule, line } of evidence) {
    const lines = groups.get(rule) ?? [];
    if (line !== null && !lines.includes(line + 1)) lines.push(line + 1);
    groups.set(rule, lines);
  }
  return [...groups].map(([rule, lines]) => ({ rule, lines }));
}

/** "record 3 below", "records 3, 4 and 5 below", "records 3, 4, 5 and 4 more below". */
export function recordsPhrase(lines: number[]): string {
  if (lines.length === 1) return `record ${lines[0]} below`;
  const more = lines.length > 3;
  const first = lines.slice(0, more ? 3 : -1).join(", ");
  return `records ${first} and ${more ? `${lines.length - 3} more` : lines.at(-1)} below`;
}

// ---- Detail --------------------------------------------------------------------------------------

function LeadDetail({
  lead,
  isDemo,
  onClose,
}: {
  lead: SiteLead;
  isDemo: boolean;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const number = lead.businessNumber ? ` (business number ${lead.businessNumber})` : "";
  const request = `Research request: ${lead.name}${number}. Found as a lead in federal grants and contracts data; not yet researched.`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(request);
      setCopied(true);
    } catch {
      window.prompt("Copy this research request:", request);
    }
  };
  const defence = lead.dndContractValue ? ` (${cad(lead.dndContractValue)} National Defence)` : "";
  const facts = {
    Location: where(lead),
    "Business number": lead.businessNumber,
    "Also appears as": lead.otherNames.join("; "),
    "In the data": `${lead.firstDate ?? "unknown"} to ${lead.lastDate ?? "unknown"}`,
    Grants: `${plural(lead.grantAgreements, "agreement")}, ${cad(lead.grantValue)}`,
    Contracts: `${plural(lead.contractCount, "contract")}, ${cad(lead.contractValue)}${defence}`,
    Topics: lead.tags.map((t) => TAG_LABELS[t]).join(", "),
  };
  const records = lead.grantCount + lead.contractCount;
  return (
    <article className={styles.card}>
      <button type="button" className={styles.back} onClick={onClose}>
        Back to results
      </button>
      <h2>{lead.name}</h2>
      <p className={styles.badge}>Unverified lead. Not researched by CANDEF.</p>
      <dl className={styles.facts}>
        {Object.entries(facts).map(
          ([term, fact]) =>
            fact && (
              <Fragment key={term}>
                <dt>{term}</dt>
                <dd className={term === "Business number" ? "num" : undefined}>{fact}</dd>
              </Fragment>
            ),
        )}
      </dl>

      <h3>Why it is a lead</h3>
      <ul className={styles.rules}>
        {lead.tierEvidence.length === 0 && <li>Flagged by the AI judge only.</li>}
        {groupRules(lead.tierEvidence).map(({ rule, lines }) => (
          <li key={rule}>
            {ruleText(rule)}
            {lines.length > 0 && ` (${recordsPhrase(lines)})`}
          </li>
        ))}
      </ul>
      {lead.reason && (
        <p className={styles.judge}>
          <b>AI judge’s note (unverified):</b> {lead.reason}
          {lead.judgeSaidNo && " The judge said no; a rule kept it on the list."}
        </p>
      )}

      <h3>
        Government records ({lead.lines.length}
        {records > lead.lines.length && ` of ${records}`})
      </h3>
      <ol className={styles.records}>
        {lead.lines.map((line, i) => (
          <Record key={i} line={line} isDemo={isDemo} />
        ))}
      </ol>

      <h3>Not in this data</h3>
      <ul className={styles.rules}>
        <li>Founding year: not in government data.</li>
        <li>What the company makes: only what the records above say.</li>
        <li>Ownership, financing and customers: not researched.</li>
      </ul>
      <p>
        <button type="button" className={styles.action} onClick={copy}>
          Copy research request
        </button>{" "}
        <span role="status" className="muted small">
          {copied && "Copied. Send it to Claude to put this company in the research queue."}
        </span>
      </p>
    </article>
  );
}

function Record({ line, isDemo }: { line: SiteLine; isDemo: boolean }) {
  const url = isDemo ? null : recordUrl(line);
  return (
    <li className={styles.record}>
      <span className="soft">
        <b>{line.kind === "grant" ? "Grant" : "Contract"}</b> · {line.date} · {line.department}
        {line.programme && ` · ${line.programme}`}
      </span>
      {line.title && <span className={styles.recordTitle}>{line.title}</span>}
      {line.description && <span className={styles.recordText}>{line.description}</span>}
      <span className={styles.recordFoot}>
        <span className="num">{cad(line.value)}</span>
        <span className="num">Ref {line.ref}</span>
        {url && (
          <a href={url} target="_blank" rel="noreferrer">
            View the government record
            <span className="visually-hidden"> (opens in a new tab)</span>
          </a>
        )}
      </span>
    </li>
  );
}
