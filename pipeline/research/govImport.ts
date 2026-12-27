/**
 * Connects research/ to the government-disclosure importer (M3-D4 loop):
 *
 *   research/ ──buildGovIndex──▶ entities.json + bodies.json ──importer──▶ proposed-agreements.json
 *        ▲                                                                  │ (human reads match report)
 *        └──────────────── acceptGovProposals (still `proposed`) ◀──────────┘
 *
 * Only the human-selected proposals enter research/, as proposed records awaiting owner review.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Agreement, type Corpus } from "../../src/domain/schema/corpus";
import { existingIdentityMatches, readAliases } from "../ingest/gov/migration";
import { append } from "../../src/domain/collections";
import { unique } from "../ingest/gov/util";
import { appendToList, AuthoringError, editYaml, loadValid } from "./authoring";
import { loadResearchCorpus } from "./load";
import { postalFsa } from "./names";

const INACTIVE = new Set(["superseded", "retracted", "rejected", "disputed"]);

export function buildGovIndex(corpus: Corpus) {
  const live = corpus.assertions.filter((a) => !INACTIVE.has(a.verification));
  const values = <T>(subject: string, predicate: string) =>
    live
      .filter((a) => a.subjectId === subject && a.predicate === predicate)
      .map((a) => a.value as T);
  const registry = (subject: string, system: string) =>
    values<{ system?: string; value?: string } | null>(subject, "registry_id").flatMap((id) =>
      id?.system === system && id.value ? [id.value] : [],
    );
  const active = corpus.organizations.filter((o) => !o.mergedInto);

  const entities = active
    .filter((o) => o.kind === "company")
    .map(({ id, name }) => ({
      orgId: id,
      names: unique([name, ...values<string>(id, "legal_name")].filter(Boolean)),
      businessNumbers: registry(id, "cra-bn"),
      postalFsas: unique(
        ["hq_location", "operations_location"]
          .flatMap((predicate) => values<{ postalCode?: string } | null>(id, predicate))
          .flatMap((location) => postalFsa(location?.postalCode) ?? []),
      ),
    }));
  const bodies = Object.fromEntries(
    active
      .filter((o) => o.kind === "government_body")
      .flatMap(({ id, name }) =>
        [...registry(id, "tbs-owner-org"), name, ...values<string>(id, "legal_name")].map((key) => [
          key,
          id,
        ]),
      ),
  );
  return { entities, bodies };
}

/**
 * Appends selected importer proposals to the recipient organizations' files, unchanged and still
 * `proposed`. Refuses anything pre-approved, already present, or citing an unregistered source.
 */
export function acceptGovProposals(
  root: string,
  proposalsFile: string,
  ids: string[],
): { accepted: string[] } {
  if (new Set(ids).size !== ids.length) throw new AuthoringError("Duplicate proposal selections");
  const proposals = (JSON.parse(readFileSync(proposalsFile, "utf8")) as unknown[]).map((p) =>
    Agreement.parse(p),
  );
  const { corpus, origins } = loadValid(root);
  const aliases = readAliases(root);
  if (new Set(proposals.map((p) => p.id)).size !== proposals.length)
    throw new AuthoringError("Duplicate proposal IDs");
  const sources = new Set(corpus.sources.map((s) => s.id));
  const present = new Set(corpus.agreements.map((g) => g.id));
  const known = [...corpus.agreements];
  const byFile = new Map<string, Agreement[]>();
  for (const id of ids) {
    const g = proposals.find((p) => p.id === id);
    if (!g) throw new AuthoringError(`${id} is not in ${proposalsFile}`);
    if (g.verification !== "proposed" || g.review !== null)
      throw new AuthoringError(
        `${id} is not a plain proposal; only owner review may approve records`,
      );
    if (present.has(id)) throw new AuthoringError(`${id} is already in research/`);
    const collisions = existingIdentityMatches(g, known, aliases);
    if (collisions.length)
      throw new AuthoringError(
        `${id}: identity or alias already in research/ (${collisions.join(", ")}); use the reconciliation dry run`,
      );
    const missing = g.evidence.map((e) => e.sourceId).filter((s) => !sources.has(s));
    if (missing.length)
      throw new AuthoringError(
        `${id} cites unregistered source(s) ${unique(missing).join(", ")}; add the dataset with \`candef source add\` first`,
      );
    const recipient = g.parties.find((p) => p.role === "prime" || p.role === "recipient");
    const origin = recipient && origins.get(recipient.orgId);
    if (!origin)
      throw new AuthoringError(`${id}: recipient ${recipient?.orgId} has no file in research/`);
    known.push(g);
    append(byFile, origin.file, g);
  }
  const originals = new Map<string, string>();
  for (const [file, list] of byFile) {
    const path = join(root, file);
    originals.set(path, readFileSync(path, "utf8"));
    editYaml(path, (doc) => {
      for (const g of list) appendToList(path, doc, "agreements", g);
    });
  }
  const after = loadResearchCorpus(root);
  if (!after.corpus) {
    for (const [path, original] of originals) writeFileSync(path, original);
    throw new AuthoringError(
      `research/ would no longer validate (edits reverted): ${after.issues.map((i) => `${i.file}:${i.path} ${i.message}`).join("; ")}`,
    );
  }
  return { accepted: ids };
}
