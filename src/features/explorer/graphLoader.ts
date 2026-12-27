/**
 * The 3D view (three.js, about 130 KB gzipped) is a separate download: phones open the 2D map by
 * default and a shared dossier link never needs it, so neither pays for it. The flat 2D map is its
 * own small chunk too. A visit that will probably show the graph starts the download at boot, in
 * parallel with the data, so desktop users do not wait for it twice. Measured 2026-10-14: every
 * route used to load 914 KB of JavaScript.
 */
import { lazy } from "react";
import { routePath } from "../../app/routePath";

/** One download at a time; a failed one may be retried (for example after the network returns). */
function once<T>(download: () => Promise<T>) {
  let pending: Promise<T> | null = null;
  return () =>
    (pending ??= download().catch((e: unknown) => {
      pending = null;
      throw e;
    }));
}

const load3D = once(() => import("./GraphView").then((m) => ({ default: m.GraphView })));
const load2D = once(() => import("./GraphView2D").then((m) => ({ default: m.GraphView2D })));
export const LazyGraphView = lazy(load3D);
export const LazyGraphView2D = lazy(load2D);

/** The explorer's phone layout (the same breakpoint as its CSS). */
export const NARROW = "(max-width: 900px)";

/** Starts the download when this page load will probably render the graph. */
export function preloadGraphForLikelyVisit() {
  const params = new URLSearchParams(window.location.search);
  if (routePath(window.location.pathname) !== "/" || params.get("view") === "list") return;
  // Desktop opens 3D and phones open 2D, unless the address names a mode.
  const mode = params.get("mode") ?? (window.matchMedia(NARROW).matches ? "2d" : "3d");
  (mode === "2d" ? load2D() : load3D()).catch(() => undefined);
}
