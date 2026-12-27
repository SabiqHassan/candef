import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const unique = <T>(values: Iterable<T>): T[] => [...new Set(values)];

export const earliest = (dates: (string | null | undefined)[]): string | null =>
  dates.filter((date) => typeof date === "string").sort()[0] ?? null;

/** For comparing text: lower-case letters and digits, one space between words, accents removed. */
export const norm = (text: string): string =>
  text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Counts under own properties, so arbitrary source text cannot reach Object.prototype. */
export function increment(record: Record<string, number>, key: string, amount = 1): void {
  const value = (Object.hasOwn(record, key) ? record[key]! : 0) + amount;
  Object.defineProperty(record, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

/** A table whose cells may hold any text: `|` is escaped and line breaks become spaces. */
export function markdownTable(headers: string[], rows: unknown[][], rightAligned = [""]): string {
  const cell = (value: unknown) =>
    String(value ?? "")
      .replaceAll("|", "\\|")
      .replace(/[\r\n]+/g, " ");
  const rule = headers.map((header) => (rightAligned.includes(header) ? "---:" : "---"));
  return [headers, rule, ...rows.map((row) => row.map(cell))]
    .map((row) => `| ${row.join(" | ")} |`)
    .join("\n");
}

export const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Runs a command-line entry point if its file is the one being executed; a failure exits 1. */
export function runAsScript(
  moduleUrl: string,
  main: (args: string[]) => Promise<number | void>,
  prefix = "",
): void {
  if (!process.argv[1] || pathToFileURL(resolve(process.argv[1])).href !== moduleUrl) return;
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code ?? 0),
    (error: unknown) => {
      console.error(prefix + message(error));
      process.exitCode = 1;
    },
  );
}

/** The chosen dataset folder, else the newest dated one in research-cache/gov-data; null if absent. */
export function datasetDir(chosen?: string): string | null {
  const cache = resolve("research-cache", "gov-data");
  const dated = existsSync(cache)
    ? readdirSync(cache).filter(
        (name) => /^\d{4}-\d{2}-\d{2}$/.test(name) && statSync(join(cache, name)).isDirectory(),
      )
    : [];
  const newest = dated.sort().at(-1);
  const dir = chosen !== undefined ? resolve(chosen) : newest && join(cache, newest);
  return dir && existsSync(dir) ? dir : null;
}
/** The folder after `--data`, else the newest one. */
export function datasetFlag(
  args: string[],
  missing = "Government dataset folder not found.",
): string {
  const at = args.indexOf("--data");
  // With no folder after the flag, `resolve` throws: a typo must not select the newest folder.
  const dir = datasetDir(at < 0 ? undefined : resolve(args[at + 1]!));
  if (!dir) throw new Error(missing);
  return dir;
}
