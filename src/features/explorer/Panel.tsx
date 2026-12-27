/** The pieces the three detail panels (company, institution, relationship) are built from. */
import { createContext, Fragment, useContext, type ReactNode } from "react";
import { X } from "lucide-react";
import { useData } from "../../app/DataContext";
import { formatAmount } from "../../domain/format";
import type { Money } from "../../domain/schema/corpus";
import type { AgreementView } from "../../domain/schema/snapshot";
import { ofFamily } from "../../ui/facts";
import styles from "./explorer.module.css";

/** Opens an organization's details; null closes them. */
export const Select = createContext<(id: string | null) => void>(() => {});

export function Panel({
  title,
  subtitle,
  closeLabel,
  onClose,
  footer,
  children,
}: {
  title: string;
  subtitle: ReactNode;
  closeLabel: string;
  /** Default: clears the selection. */
  onClose?: () => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const select = useContext(Select);
  return (
    <div className={styles.card}>
      <header className={styles.cardHead}>
        <div className={styles.cardTitle}>
          <h2>{title}</h2>
          {subtitle}
        </div>
        <button
          className={styles.iconBtn}
          aria-label={closeLabel}
          onClick={onClose ?? (() => select(null))}
        >
          <X size={16} />
        </button>
      </header>
      <div className={styles.cardBody}>{children}</div>
      {footer && <footer className={styles.cardFoot}>{footer}</footer>}
    </div>
  );
}

export const Badge = ({ children }: { children: ReactNode }) => (
  <span className={styles.badge}>{children}</span>
);

export const Section = ({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) => (
  <section className={styles.section} aria-labelledby={id}>
    <h3 id={id}>{title}</h3>
    {children}
  </section>
);

/** An organization's name as a link to its own panel. */
export function OrgLink({ id }: { id: string }) {
  const select = useContext(Select);
  return (
    <button className={styles.linkBtn} onClick={() => select(id)}>
      {useData().org.get(id)?.name}
    </button>
  );
}

const FAMILIES = [
  ["procurement", "Procurement contracts"],
  ["grant_contribution", "Grants and contributions"],
  ["other_transfer", "Other transfer payments"],
] as const;

/**
 * Lines of a fact list that count agreements shown elsewhere (`derived` says where). A note gets the
 * sum of the stated Canadian-dollar amounts (others never convert) and how many there are.
 */
export const AgreementCounts = ({
  agreements,
  moneyOf,
  notes,
  derived,
  transfersDerived = derived,
}: {
  agreements: AgreementView[];
  moneyOf: (g: AgreementView) => Money | null | undefined;
  notes: Record<(typeof FAMILIES)[number][0], (cad: string, counted: number) => string | false>;
  derived: string;
  transfersDerived?: string;
}) =>
  FAMILIES.map(([family, label]) => {
    const list = ofFamily(agreements, family);
    const transfers = family === "other_transfer";
    if (transfers && !list.length) return null;
    const amounts = list
      .map(moneyOf)
      .flatMap((m) => (m?.amount && m.currency === "CAD" ? Number(m.amount) : []));
    const total = amounts.reduce((sum, n) => sum + n, 0);
    const note = list.length > 0 && notes[family](formatAmount(total, "CAD"), amounts.length);
    return (
      <Fragment key={family}>
        <dt>{label}</dt>
        <dd data-derived={transfers ? transfersDerived : derived}>
          <span className="num">{list.length}</span>
          {note && <span className="muted small"> {note}</span>}
        </dd>
      </Fragment>
    );
  });
