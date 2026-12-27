/**
 * Corrections and takedowns (ARCHITECTURE §8, docs/CORRECTIONS.md).
 *
 * OWNER ONLY, like review: retracting changes what the public sees. `candef retract` requires an
 * interactive terminal; tests use temporary synthetic corpora.
 *
 * A retraction sets `verification: retracted` (the compiler never publishes it) and appends an entry
 * to research/takedowns.yaml. The `takedown-respected` gate then fails any build in which a logged
 * ID is publishable again; assertion IDs derive from content, so re-adding the same fact is caught.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isSeq, parse, parseDocument } from "yaml";
import { z } from "zod";
import type { Corpus } from "../../src/domain/schema/corpus";
import { AuthoringError, loadValid } from "./authoring";
import { ownerRecords } from "./records";
import { editRecords, NOT_A_REVIEWER } from "./review";

const Takedown = z.object({
  date: z.string(),
  ids: z.array(z.string()).min(1),
  /** Why, in plain words. Never personal details of whoever asked. */
  reason: z.string().min(3),
  by: z.string(),
});
export type Takedown = z.infer<typeof Takedown>;

const TAKEDOWN_FILE = "takedowns.yaml";

export function readTakedowns(root: string): Takedown[] {
  const file = join(root, TAKEDOWN_FILE);
  if (!existsSync(file)) return [];
  return z.array(Takedown).parse(parse(readFileSync(file, "utf8")) ?? []);
}

/** Gate: nothing in the takedown log may be publishable. */
export function takedownFailures(corpus: Corpus, takedowns: Takedown[]) {
  const logged = new Set(takedowns.flatMap((t) => t.ids));
  const ids = ownerRecords(corpus)
    .filter(({ record }) => logged.has(record.id) && record.verification === "verified")
    .map(({ record }) => record.id);
  return ids.length
    ? [
        {
          gate: "takedown-respected",
          message: "Records in research/takedowns.yaml are publishable again; retract them",
          ids,
        },
      ]
    : [];
}

export function retractRecords(
  root: string,
  req: { ids: string[]; by: string; at: string; reason: string },
): { retracted: string[] } {
  if (!req.by.trim() || NOT_A_REVIEWER.test(req.by))
    throw new AuthoringError(`"${req.by}" cannot retract records; takedowns are the owner's`);
  const entry = Takedown.parse({ date: req.at, ids: req.ids, reason: req.reason, by: req.by });
  const { corpus, origins } = loadValid(root);
  const known = new Set(ownerRecords(corpus).map((r) => r.record.id));
  const targets = req.ids.map((id) => {
    const origin = known.has(id) && origins.get(id);
    if (!origin) throw new AuthoringError(`unknown or unretractable record ${id}`);
    return { origin };
  });
  editRecords(root, targets, (node) => node.set("verification", "retracted"));

  const logFile = join(root, TAKEDOWN_FILE);
  const log = parseDocument(existsSync(logFile) ? readFileSync(logFile, "utf8") : "[]\n");
  if (!isSeq(log.contents)) throw new AuthoringError(`${TAKEDOWN_FILE} must be a list`);
  log.contents.flow = false;
  log.add(log.createNode(entry));
  writeFileSync(logFile, log.toString());
  return { retracted: req.ids };
}
