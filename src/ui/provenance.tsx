/**
 * Provenance-aware display primitives. Every fact in the UI goes through <FactValue> so the data
 * state (verified, unconfirmed, undisclosed, not found, not researched, disputed) is always visible
 * and every verified value links to its evidence.
 */
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { STATE_LABEL, formatPartialDate } from "../domain/format";
import { dedupe, type ClaimBasis } from "../domain/claims";
import type { Citation, Fact, OrgView, VerificationView } from "../domain/schema/snapshot";
import { safeHref } from "../domain/url";
import { decodeGovLocator, departmentLookup, type DepartmentLookup } from "../domain/locator";
import type { SnapshotIndex } from "../domain/index";
import { useData } from "../app/DataContext";
import styles from "./provenance.module.css";

const lookups = new WeakMap<SnapshotIndex, DepartmentLookup>();
function departmentsOf(ix: SnapshotIndex): DepartmentLookup {
  const known = lookups.get(ix) ?? departmentLookup(ix.org.values());
  lookups.set(ix, known);
  return known;
}

/** A source locator: government row locators as labelled fields (fingerprint on demand), else raw. */
export function LocatorText({ locator }: { locator: string }) {
  const decoded = decodeGovLocator(locator, departmentsOf(useData()));
  if (!decoded) return <code>{locator}</code>;
  return (
    <span className={styles.rowLocator} data-row-locator={decoded.form}>
      {decoded.fields.map((f) => (
        <span key={f.label} className={styles.rowField}>
          <span className="muted">{f.label}:</span> {f.value}
        </span>
      ))}
      {decoded.fingerprint && (
        <details className={styles.fingerprint}>
          <summary>Row fingerprint</summary>
          <code>{decoded.fingerprint}</code>
        </details>
      )}
    </span>
  );
}

export function StateNote({
  state,
  asOf,
}: Pick<Fact<unknown>, "state"> & { asOf?: string | null }) {
  return (
    <span className={`small ${styles[state] ?? ""}`} data-state={state}>
      {STATE_LABEL[state]}
      {state === "not_found" && asOf ? `, as of ${formatPartialDate(asOf)}` : ""}
    </span>
  );
}

interface FactProps<T> {
  fact: Fact<T>;
  render?: (v: T) => ReactNode;
  /** Dossier only: earlier approved values replaced by supersession. */
  showHistory?: boolean;
}

export function FactValue<T>({ fact, render = String, showHistory = false }: FactProps<T>) {
  if (fact.state === "disputed" && fact.alternatives)
    return (
      <span className={styles.disputed}>
        <StateNote state="disputed" />
        {fact.alternatives.map((alt, i) => (
          <span key={i} className={styles.fact}>
            <span>{render(alt.value)}</span>
            <EvidenceChips assertionIds={alt.assertionIds} />
          </span>
        ))}
      </span>
    );
  if (fact.state !== "verified" || fact.value === null)
    return <StateNote state={fact.state} asOf={fact.asOf} />;
  const interpreted = fact.epistemic === "analyst_interpretation";
  const current = (
    <span className={styles.fact}>
      <span>
        {render(fact.value)}
        {fact.endedOn ? ` (until ${formatPartialDate(fact.endedOn)})` : ""}
      </span>
      {interpreted && (
        <span className={styles.tag} title="Analyst interpretation based on cited sources">
          Analyst
        </span>
      )}
      <EvidenceChips
        assertionIds={fact.assertionIds}
        basis={interpreted ? "interpretation" : "sourced"}
      />
    </span>
  );
  if (!showHistory || !fact.history?.length) return current;
  return (
    <span className={styles.withHistory}>
      {current}
      {fact.history.map((h, i) => (
        <span key={i} className="muted small" data-state="superseded">
          Previously {render(h.value)}
          {h.replacedOn ? ` (until ${formatPartialDate(h.replacedOn)})` : ""}{" "}
          <EvidenceChips assertionIds={h.assertionIds} />
        </span>
      ))}
    </span>
  );
}

/** One line of a fact list: the label and its value with evidence. */
export function FactRow<T>({ label, ...fact }: FactProps<T> & { label: string }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>
        <FactValue {...fact} />
      </dd>
    </>
  );
}

export function EvidenceChips({
  assertionIds,
  basis,
}: {
  assertionIds: string[];
  basis?: ClaimBasis;
}) {
  const { snap } = useData();
  const citations = assertionIds.flatMap((id) => snap.assertions[id]?.evidence ?? []);
  return <CitationChips citations={citations} basis={basis} recordIds={assertionIds} />;
}

const MAX_CHIPS = 3;
/** The least height of a citation card (CSS pixels); a longer text scrolls inside it. */
const MIN_CARD = 120;

/** The part of the window in which something inside `el` can be seen: its scrolling ancestor's. */
function visibleArea(el: Element) {
  let box = el.parentElement;
  while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
  const { left = 0, top = 0 } = box?.getBoundingClientRect() ?? {};
  return {
    left: Math.max(0, left),
    top: Math.max(0, top),
    right: Math.min(window.innerWidth, left + (box?.clientWidth ?? Infinity)),
    bottom: Math.min(window.innerHeight, top + (box?.clientHeight ?? Infinity)),
  };
}

interface Claim {
  citations: Citation[];
  basis?: ClaimBasis;
  /** The records behind the claim: their verification basis is shown in the card (D-21 section 9). */
  recordIds?: string[];
}

/** One chip per cited source, each opening a card that shows the locators used for this claim. */
export function CitationChips({ citations, ...claim }: Claim) {
  const bySource = new Map<string, Citation[]>();
  for (const c of dedupe(citations))
    bySource.set(c.sourceId, [...(bySource.get(c.sourceId) ?? []), c]);
  if (bySource.size === 0) return null;
  return (
    <span className={styles.chips}>
      {[...bySource].slice(0, MAX_CHIPS).map(([id, list]) => (
        <SourceChip key={id} sourceId={id} citations={list} {...claim} />
      ))}
      {bySource.size > MAX_CHIPS && (
        <span className="muted tiny">+{bySource.size - MAX_CHIPS}</span>
      )}
    </span>
  );
}

const QUALITY_LABEL: Record<Citation["quality"], string> = {
  body: "Stated in the source text",
  headline: "Headline or title only",
  related_link: "Reached through a related link",
  metadata: "Page or record metadata",
};

const CLAIM_BASIS_LABEL: Record<ClaimBasis, string> = {
  sourced: "Sourced fact: the source states it",
  interpretation: "Analyst interpretation: reasoned from the cited sources",
  derived: "Derived: computed from cited records",
};

/**
 * A source chip and its citation card. The card opens BELOW the chip (so it never covers the
 * heading above a value) and flips above only when there is no room below.
 */
function SourceChip({
  sourceId,
  citations,
  basis = "sourced",
  recordIds = [],
}: Claim & { sourceId: string }) {
  const { snap } = useData();
  /** Hover previews the card; a click pins it open (click again, Escape or leaving by keyboard closes). */
  const [card, setCard] = useState<"closed" | "preview" | "pinned">("closed");
  const [place, setPlace] = useState({ above: false, left: -8, max: 0, scrolls: false });
  const wrapRef = useRef<HTMLSpanElement>(null);
  const popRef = useRef<HTMLSpanElement>(null);
  const chipRef = useRef<HTMLButtonElement>(null);
  const popId = useId();
  const open = card !== "closed";

  useLayoutEffect(() => {
    if (!open || !wrapRef.current || !popRef.current) return;
    const chip = wrapRef.current.getBoundingClientRect();
    const pop = popRef.current.getBoundingClientRect();
    // Scrolling panels and tables cut off what leaves them, so the card stays inside.
    const area = visibleArea(wrapRef.current);
    const below = area.bottom - chip.bottom;
    const over = chip.top - area.top;
    const right = area.right - 8 - pop.width;
    const height = popRef.current.lastElementChild!.scrollHeight + 2;
    // What sticks out at the bottom can be scrolled to; what sticks out at the top cannot.
    const above = below < height + 12 && over > Math.max(below, MIN_CARD + 12);
    const max = Math.max(MIN_CARD, (above ? over : below) - 12);
    setPlace({
      above,
      left: Math.max(area.left + 8, Math.min(chip.left - 8, right)) - chip.left,
      max,
      scrolls: height > max,
    });
  }, [open]);

  const s = snap.sources[sourceId];
  if (!s) return null;
  const checks = verificationLabels(snap.verification, recordIds);
  const href = safeHref(s.url);
  return (
    <span
      ref={wrapRef}
      className={styles.chipWrap}
      onMouseLeave={() => setCard((c) => (c === "preview" ? "closed" : c))}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setCard("closed")}
      onKeyDown={(e) => e.key === "Escape" && setCard("closed")}
    >
      <button
        ref={chipRef}
        type="button"
        className={styles.chip}
        data-source-chip=""
        aria-expanded={open}
        aria-controls={popId}
        aria-label={`Source: ${s.publisher}, ${s.title}`}
        onClick={() => setCard((c) => (c === "pinned" ? "closed" : "pinned"))}
        onMouseEnter={() => setCard((c) => (c === "closed" ? "preview" : c))}
      >
        {s.tier}
      </button>
      {open && (
        <span
          id={popId}
          ref={popRef}
          role="group"
          aria-label={`Citation: ${s.publisher}`}
          className={styles.pop}
          data-citation-card=""
          data-placement={place.above ? "above" : "below"}
          style={{ left: place.left }}
        >
          {/* A visible way to dismiss a pinned card (touch and pointer users); Escape also works. */}
          {card === "pinned" && (
            <button
              type="button"
              className={styles.popClose}
              aria-label="Close citation"
              onClick={() => {
                setCard("closed");
                chipRef.current?.focus();
              }}
            >
              ×
            </button>
          )}
          <span
            className={styles.popBody}
            style={{ maxHeight: place.max || undefined }}
            // Also focusable by a click when it does not scroll yet: a row fingerprint can open.
            tabIndex={place.scrolls ? 0 : -1}
          >
            <strong>{s.publisher}</strong>
            <span>{s.title}</span>
            <span className="muted">
              {tierLabel(s.tier)}. Published {formatPartialDate(s.publishedOn)}. Retrieved{" "}
              {s.retrievedAt.slice(0, 10)}.
            </span>
            <span className={styles.popSection}>Where in the source</span>
            <ul className={styles.locators}>
              {citations.map((c) => (
                <li key={c.locator}>
                  <LocatorText locator={c.locator} />
                  <span className="muted"> {QUALITY_LABEL[c.quality]}</span>
                </li>
              ))}
            </ul>
            <span className="muted">{CLAIM_BASIS_LABEL[basis]}</span>
            {checks.length > 0 && <span className={styles.popSection}>Verification</span>}
            {checks.map((c) => (
              <span key={c.label} className={styles.check} data-verification={c.kind}>
                {c.label}
              </span>
            ))}
            {isFictional(s.url) ? (
              <span className="muted">Fictional source (demonstration data)</span>
            ) : href ? (
              <a href={href} target="_blank" rel="noreferrer noopener">
                Open source
              </a>
            ) : (
              <span className="muted">Source link unavailable</span>
            )}
          </span>
        </span>
      )}
    </span>
  );
}

/** Distinct verification labels of the records behind a claim, in record order. */
export function verificationLabels(
  verification: Record<string, VerificationView> | undefined,
  recordIds: string[],
): VerificationView[] {
  const views = recordIds.flatMap((id) => verification?.[id] ?? []);
  return views.filter((v, i) => views.findIndex((other) => other.label === v.label) === i);
}

/** Demonstration sources have an address that can never resolve. */
export const isFictional = (url: string) => url.includes("example.invalid");

const TIER_LABEL: Record<string, string> = {
  T1: "Official record",
  T2: "First-party statement",
  T3: "Independent reporting",
  T4: "Other source",
};
export const tierLabel = (tier: string) => TIER_LABEL[tier] ?? tier;

/** Marks a demonstration entity (the local preview has its own banner instead). */
export function DemoTag({ org }: { org: OrgView }) {
  const { snap } = useData();
  if (!org.isDemo || snap.meta.preview) return null;
  return (
    <span className={styles.demoTag} title="Fictional demonstration entity">
      Fictional
    </span>
  );
}
