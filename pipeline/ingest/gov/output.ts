import { randomUUID } from "node:crypto";
import { lstat, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** For `.catch`: a missing file is undefined; any other failure is still thrown. */
export function ignoreMissing(error: NodeJS.ErrnoException): undefined {
  if (error.code !== "ENOENT") throw error;
}

/** Where a path that may not exist yet really is, with junctions and symbolic links resolved. */
export async function physicalPath(path: string): Promise<string> {
  const real = await realpath(path).catch((error: NodeJS.ErrnoException) => {
    if (dirname(path) === path) throw error;
    return ignoreMissing(error);
  });
  return real ?? join(await physicalPath(dirname(path)), basename(path));
}

/**
 * Where an output folder really is. It must be inside research-cache/, or inside the named folder of
 * it, both as written and with links resolved.
 */
export async function assertCacheDir(root: string, output: string, folder = ""): Promise<string> {
  const isInside = (base: string, path: string) => {
    const rel = relative(base, path);
    return rel !== "" && rel.split(sep)[0] !== ".." && !isAbsolute(rel);
  };
  const cache = resolve(root, "research-cache");
  const target = resolve(root, output);
  if (!isInside(cache, target)) throw new Error("--out must be inside research-cache/");
  const physical = await physicalPath(target);
  // A linked research-cache root itself must not alias the research corpus or another directory.
  if ((await physicalPath(cache)) !== cache || !isInside(cache, physical))
    throw new Error("--out must resolve inside the actual research-cache/ directory");
  const base = await physicalPath(join(cache, folder));
  if (physical !== base && !isInside(base, physical))
    throw new Error(`--out must be inside research-cache/${folder}/`);
  return physical;
}

async function assertRegularOutput(path: string): Promise<void> {
  const stat = await lstat(path).catch(ignoreMissing);
  if (stat?.isSymbolicLink()) throw new Error(`Refusing linked output: ${path}`);
  if (stat && !stat.isFile()) throw new Error(`Refusing non-file output: ${path}`);
}

/** Replace directory entries instead of following existing symbolic or hard links. */
export async function writeReviewOutputs(
  directory: string,
  files: Record<string, string>,
): Promise<void> {
  for (const name of Object.keys(files)) await assertRegularOutput(join(directory, name));
  for (const [name, content] of Object.entries(files)) {
    const target = join(directory, name);
    const temporary = join(directory, `.tbs-${randomUUID()}.tmp`);
    await writeFile(temporary, content, { flag: "wx" });
    try {
      await assertRegularOutput(target);
      await rename(temporary, target);
    } finally {
      await rm(temporary, { force: true });
    }
  }
}
