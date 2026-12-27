export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
export const inside = (x: number, y: number, r: Rect) =>
  x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height;
export interface LabelCandidate extends Rect {
  index: number;
  priority: number;
  weight: number;
  related: boolean;
  /** Fallback x (label left of its node), tried when `x` collides or runs off the viewport. */
  altX?: number;
}
/** Whether a box, with its left edge at `x`, lies inside `area` and overlaps none of the others. */
export const fits = (x: number, box: Rect, area: Rect, others: readonly Rect[]) =>
  x >= area.x &&
  box.y >= area.y &&
  x + box.width <= area.x + area.width &&
  box.y + box.height <= area.y + area.height &&
  !others.some(
    (o) =>
      x < o.x + o.width &&
      x + box.width > o.x &&
      box.y < o.y + o.height &&
      box.y + box.height > o.y,
  );
/**
 * Places labels in `area` by priority, then weight, each where it overlaps no reserved box and no
 * label placed before it. Related overflow includes budget/collision/offscreen rejections. Accepted
 * labels carry the x actually used (`x`, else `altX`).
 */
export function placeLabels(
  candidates: readonly LabelCandidate[],
  budget: number,
  area: Rect,
  reserved: readonly Rect[] = [],
) {
  const labels: LabelCandidate[] = [];
  const taken = [...reserved];
  let overflow = 0;
  const ordered = [...candidates].sort(
    (a, b) => a.priority - b.priority || b.weight - a.weight || a.index - b.index,
  );
  for (const c of ordered) {
    const x =
      labels.length < budget
        ? [c.x, c.altX ?? c.x].find((x) => fits(x, c, area, taken))
        : undefined;
    if (x !== undefined) {
      labels.push({ ...c, x });
      taken.push(labels.at(-1)!);
    } else if (c.related) overflow++;
  }
  return { labels, overflow };
}
