/** What the research scripts share: `--name value` flags and the common folders. */
import { resolve } from "node:path";

export const args = process.argv.slice(2);
/** The argument after `--name`; undefined without the flag. */
export const flag = (name: string): string | undefined =>
  args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined;

export const researchDir = resolve(flag("dir") ?? "research");
export const cache = resolve(flag("cache") ?? "research-cache");
