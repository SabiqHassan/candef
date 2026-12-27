/** What a UX-review bundle is; shared by capture.ts, which makes one, and run.ts, which checks it. */
import { hash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const APPROVED_BRIEF = "docs/ux-review/brief.md";
export const bundleFolder = (id: string) => join("research-cache", "ux-review", id);

export interface BundleManifest {
  id: string;
  dataMode: string;
  createdAt: string;
  files: { file: string; sha256: string }[];
}

/** Every file a bundle may contain, as it is on disk now. */
export const bundleFiles = (folder: string): BundleManifest["files"] =>
  [...readdirSync(join(folder, "screenshots")).map((n) => `screenshots/${n}`), "brief.md"].map(
    (file) => ({ file, sha256: hash("sha256", readFileSync(join(folder, file))) }),
  );
