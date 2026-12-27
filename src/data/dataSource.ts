/**
 * Data access boundary (ARCHITECTURE §3). The UI only talks to `dataSource`; today it is a static
 * snapshot, later an API. Swapping implementations must not touch components.
 */
import {
  SNAPSHOT_SCHEMA_VERSION,
  type Snapshot,
  type SnapshotManifest,
} from "../domain/schema/snapshot";

/**
 * Why a dataset could not be loaded, in terms a visitor can act on. `message` is shown to people,
 * so it never contains developer instructions or parser jargon.
 */
export class DataLoadError extends Error {
  constructor(
    readonly kind: "network" | "http" | "damaged" | "incompatible" | "timeout",
    message: string,
  ) {
    super(message);
  }
}

/** The top-level parts every reader of a snapshot depends on; checked before anything renders. */
const REQUIRED_PARTS = [
  "meta",
  "taxonomy",
  "organizations",
  "rounds",
  "agreements",
  "acquisitions",
  "assertions",
  "sources",
  "graph",
  "coverage",
] as const;

async function get(url: string, what: string, init: RequestInit): Promise<Response> {
  const res = await fetch(url, init);
  if (!res.ok)
    throw new DataLoadError("http", `The ${what} is unavailable right now (HTTP ${res.status}).`);
  return res;
}

/** Formats that differ only in the last number can be read. */
const format = (version: unknown) => String(version).split(".", 2).join(".");

/** Truncated transfers, and hosts that answer a missing file with their HTML page, are not JSON. */
function parseSnapshot(text: string): Snapshot {
  let snap: Partial<Snapshot> | null = null;
  try {
    snap = JSON.parse(text) as Partial<Snapshot> | null;
  } catch {
    // Reported below.
  }
  if (!REQUIRED_PARTS.every((part) => snap?.[part] != null) || !Array.isArray(snap?.organizations))
    throw new DataLoadError(
      "damaged",
      "The data file arrived incomplete or damaged. Please try again.",
    );
  return snap as Snapshot;
}

export class StaticSnapshotSource {
  constructor(
    private readonly baseUrl: string,
    /** Whole-load budget. What has not arrived by then is treated as failed, not pending. */
    private readonly timeoutMs = 45_000,
  ) {}

  async load(): Promise<Snapshot> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), this.timeoutMs);
    try {
      return await this.fetchSnapshot(abort.signal);
    } catch (e) {
      if (abort.signal.aborted)
        throw new DataLoadError(
          "timeout",
          "Loading the data took too long. Check your connection and try again.",
        );
      if (e instanceof DataLoadError) throw e;
      throw new DataLoadError(
        "network",
        "The data could not be reached. Check your connection and try again.",
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private async fetchSnapshot(signal: AbortSignal): Promise<Snapshot> {
    performance.mark("candef:load-start");
    const index = await get(`${this.baseUrl}/manifest.json`, "dataset index", {
      cache: "no-store",
      signal,
    });
    const manifest = (await index.json().catch(() => null)) as Partial<SnapshotManifest> | null;
    if (typeof manifest?.current !== "string")
      throw new DataLoadError("damaged", "The dataset index is damaged. Please try again later.");
    if (format(manifest.schemaVersion) !== format(SNAPSHOT_SCHEMA_VERSION))
      throw new DataLoadError(
        "incompatible",
        `This version of CANDEF cannot read the current data (data format ${manifest.schemaVersion}, expected ${SNAPSHOT_SCHEMA_VERSION}). Reloading the page usually fetches the matching version.`,
      );
    const res = await get(`${this.baseUrl}/${manifest.current}`, "data file", { signal });
    // Download and parse are timed separately (performance marks; read by the stress harness).
    const text = await res.text();
    performance.mark("candef:snapshot-downloaded");
    const snap = parseSnapshot(text);
    performance.mark("candef:snapshot-parsed");
    return snap;
  }
}

/**
 * Which dataset this build reads (set at build time): `--mode research` → research, `--mode stress`
 * → the synthetic stress dataset (fictional, scale tests only), otherwise the demo.
 */
export const DATASET =
  (["research", "stress"] as const).find((d) => d === import.meta.env.VITE_DATASET) ?? "demo";

export const dataSource = new StaticSnapshotSource(`${import.meta.env.BASE_URL}data/${DATASET}`);
