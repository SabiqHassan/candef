import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { DataLoadError, dataSource } from "../data/dataSource";
import { indexSnapshot, type SnapshotIndex } from "../domain";

const Ctx = createContext<SnapshotIndex | null>(null);

export function useData(): SnapshotIndex {
  const v = useContext(Ctx);
  if (!v) throw new Error("useData must be used inside <DataProvider>");
  return v;
}

/** The dataset, ready to use, or why there is none, in words for the visitor. */
async function load(): Promise<{ index?: SnapshotIndex; error?: string }> {
  try {
    const index = indexSnapshot(await dataSource.load());
    performance.mark("candef:indexed");
    return { index };
  } catch (e) {
    // Only our own, visitor-readable messages are shown; anything else is a bug to report.
    const unexpected = "Something unexpected went wrong while preparing the data.";
    return { error: e instanceof DataLoadError ? e.message : unexpected };
  }
}

export function DataProvider({ children }: { children: ReactNode }) {
  /** Neither while loading. */
  const [{ index, error }, setLoaded] = useState<Awaited<ReturnType<typeof load>>>({});
  useEffect(() => void load().then(setLoaded), []);
  const retry = () => {
    setLoaded({});
    void load().then(setLoaded);
  };

  if (index) return <Ctx.Provider value={index}>{children}</Ctx.Provider>;
  if (!error)
    return (
      <div className="boot" role="status">
        Loading the company universe…
      </div>
    );
  return (
    <div className="boot" role="alert">
      <p>The dataset could not be loaded. {error}</p>
      <p>
        <button type="button" className="boot-action" onClick={retry}>
          Try again
        </button>
      </p>
      {import.meta.env.DEV && (
        <p className="muted small">
          Developer note: run <code>npm run data:demo</code> to build the demonstration dataset,
          then reload.
        </p>
      )}
    </div>
  );
}
