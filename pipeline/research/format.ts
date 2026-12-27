/**
 * The same formatting check CI runs (`prettier --check .`), limited to the research folder, so a
 * researcher sees it in `candef validate` before committing instead of in a failed CI run.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import * as prettier from "prettier";

/** Files under `root` that `prettier --check` would report, relative to `root`. */
export async function unformattedFiles(root: string): Promise<string[]> {
  const ignorePath = resolve(".prettierignore");
  const out: string[] = [];
  for (const path of (readdirSync(root, { recursive: true }) as string[]).sort()) {
    const file = join(root, path);
    const info = await prettier.getFileInfo(file, { ignorePath });
    if (info.ignored || !info.inferredParser) continue;
    const options = { ...(await prettier.resolveConfig(file)), filepath: file };
    if (!(await prettier.check(readFileSync(file, "utf8"), options)))
      out.push(path.replaceAll("\\", "/"));
  }
  return out;
}
