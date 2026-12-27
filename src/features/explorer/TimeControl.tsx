/**
 * Time view control (docs/TIME_VIEW.md): all years, relationships that began by a year, or those
 * active during a year. State lives in the URL (asof, tmode) like every other explorer setting.
 */
import { describeTimeFilter, type TimeFilter, type TimeStats } from "../../domain/time";
import { plural } from "../../ui/facts";
import styles from "./explorer.module.css";

export function TimeControl({
  filter,
  extent,
  onChange,
}: {
  /** Its year is always inside the extent. */
  filter: TimeFilter | null;
  extent: { min: number; max: number };
  onChange: (filter: TimeFilter | null) => void;
}) {
  const year = filter?.year ?? extent.max;
  return (
    <div className={styles.time} role="group" aria-label="Time view">
      <label>
        <span>Time</span>
        <select
          value={filter?.mode ?? "all"}
          onChange={({ target: { value } }) =>
            onChange(value === "all" ? null : { mode: value as TimeFilter["mode"], year })
          }
        >
          <option value="all">All years</option>
          <option value="began">Began by end of</option>
          <option value="active">Active during</option>
        </select>
      </label>
      {filter && (
        <>
          <input
            type="range"
            min={extent.min}
            max={extent.max}
            step={1}
            value={year}
            aria-label="Year"
            aria-valuetext={String(year)}
            onChange={(e) => onChange({ ...filter, year: Number(e.target.value) })}
          />
          <output className={styles.timeYear} aria-hidden="true">
            {year}
          </output>
        </>
      )}
    </div>
  );
}

/** One plain sentence on what the time filter shows and what it leaves out, and why. */
export function timeStatus(filter: TimeFilter, { shown, undated, noEnd }: TimeStats): string {
  const parts = [`Showing ${describeTimeFilter(filter)}: ${plural(shown, "record")}.`];
  if (undated)
    parts.push(
      `${plural(undated, "record")} ${undated === 1 ? "has no date and is" : "have no date and are"} not placed in time.`,
    );
  if (noEnd)
    parts.push(
      `${plural(noEnd, "agreement")} ${noEnd === 1 ? "has no disclosed end date, so it is" : "have no disclosed end date, so they are"} not counted as active.`,
    );
  return [...parts, "Cards, dossiers and the list show current facts."].join(" ");
}
