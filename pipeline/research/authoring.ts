/**
 * Authoring operations behind the `candef` CLI (M3-B1, B2, B6). Every write creates or edits YAML
 * in research/ and leaves records `proposed`; nothing here can verify or approve anything.
 * Edits go through the `yaml` Document API so comments and layout survive.
 */
import { hash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { Document, isMap, isSeq, parseDocument, stringify } from "yaml";
import {
  type Corpus,
  OrgKind,
  ResearchAttempt,
  Source,
  Tier,
} from "../../src/domain/schema/corpus";
import { type LoadResult, loadResearchCorpus, type Origin } from "./load";
import { nameKey } from "./names";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** ULID: 48-bit millisecond time + 80 random bits, Crockford base32 (26 chars). */
export function ulid(now = Date.now(), random: Uint8Array = randomBytes(10)): string {
  let bits = BigInt(now);
  for (const b of random) bits = (bits << 8n) | BigInt(b);
  let id = "";
  for (let i = 0; i < 26; i++) {
    id = CROCKFORD[Number(bits & 31n)] + id;
    bits >>= 5n;
  }
  return id;
}

export function slugify(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/** Canonical URL for source identity: lowercase host, no fragment, no tracking params, no trailing slash. */
export function canonicalUrl(raw: string): string {
  const u = new URL(raw);
  u.hash = "";
  u.hostname = u.hostname.toLowerCase();
  for (const key of [...u.searchParams.keys()])
    if (/^(utm_|fbclid$|gclid$|mc_)/i.test(key)) u.searchParams.delete(key);
  u.searchParams.sort();
  let s = u.toString();
  if (s.endsWith("/") && u.pathname !== "/") s = s.slice(0, -1);
  return s;
}

/** Source IDs are derived from the canonical URL (F-12), so the same page is never added twice. */
export function sourceIdForUrl(url: string): string {
  return `src_${hash("sha256", canonicalUrl(url)).slice(0, 12)}`;
}

export class AuthoringError extends Error {}

/**
 * Today's date (YYYY-MM-DD) on the researcher's own clock. A UTC date would stamp evening work in
 * Canada with tomorrow's date. Timestamps (retrievedAt) stay in UTC.
 */
export function localDate(d = new Date()): string {
  return d.toLocaleDateString("sv-SE");
}

/** The corpus and where each record was authored; refuses while research/ has problems. */
export function loadValid(
  root: string,
  load: (root: string) => LoadResult = loadResearchCorpus,
): { corpus: Corpus; origins: Map<string, Origin> } {
  const { corpus, origins } = load(root);
  if (!corpus) throw new AuthoringError("research/ does not validate; run `candef validate`");
  return { corpus, origins };
}

/** Edits one research file through its YAML document, so comments and layout survive. */
export function editYaml(file: string, edit: (doc: Document) => void): void {
  const doc = parseDocument(readFileSync(file, "utf8"));
  if (!isMap(doc.contents)) throw new AuthoringError(`${shortPath(file)} is not a mapping`);
  edit(doc);
  writeFileSync(file, doc.toString());
}

export function appendToList(file: string, doc: Document, field: string, entry: object): void {
  const list = doc.get(field, true);
  if (list === undefined || list === null) doc.set(field, doc.createNode([entry]));
  else if (isSeq(list)) {
    list.flow = false; // `research: []` from the skeleton becomes a block list
    list.add(doc.createNode(entry));
  } else throw new AuthoringError(`${shortPath(file)}: ${field} must be a list`);
}

/** `orgs/<slug>.yaml` or `sources/<id>.yaml`. */
const shortPath = (file: string) => `${basename(dirname(file))}/${basename(file)}`;

function existing(root: string): Corpus {
  const { corpus, issues } = loadResearchCorpus(root);
  if (!corpus)
    throw new AuthoringError(
      `research/ has ${issues.length} problem(s); run \`candef validate\` first`,
    );
  return corpus;
}

/** Creates research/orgs/<slug>.yaml; refuses a duplicate slug or a name that normalizes to an existing one. */
export function newOrg(
  root: string,
  input: { kind: string; name: string; slug?: string; by: string },
): { id: string; file: string } {
  const kind = OrgKind.parse(input.kind);
  const slug = input.slug ?? slugify(input.name);
  if (!slug) throw new AuthoringError("name produces an empty slug");
  const file = join(root, "orgs", `${slug}.yaml`);
  if (existsSync(file)) throw new AuthoringError(`orgs/${slug}.yaml already exists`);
  if (existsSync(root)) {
    const corpus = existing(root);
    const key = nameKey(input.name);
    const sameName = (name: unknown) => typeof name === "string" && nameKey(name) === key;
    const legalNames = corpus.assertions.filter((a) => a.predicate === "legal_name");
    const owners = new Set(legalNames.filter((a) => sameName(a.value)).map((a) => a.subjectId));
    const clash = corpus.organizations.find(
      (o) => o.kind === kind && (sameName(o.name) || owners.has(o.id)),
    );
    if (clash)
      throw new AuthoringError(
        `"${input.name}" matches existing ${clash.kind} ${clash.id} (${clash.name}); add facts there, or record a distinctFrom decision`,
      );
    if (corpus.organizations.some((o) => o.slug === slug))
      throw new AuthoringError(`slug "${slug}" is already used`);
  }
  const id = `org_${ulid()}`;
  mkdirSync(join(root, "orgs"), { recursive: true });
  writeFileSync(
    file,
    // Block style: Prettier leaves it unchanged whatever the name length (CI runs prettier --check).
    `# Created by candef new (${localDate()}). Everything here stays proposed until the owner reviews it.
# Research topics with no ledger entry show as "not yet researched": identity, financing, agreements, eligibility.
org:
  id: ${id}
  kind: ${kind}
  slug: ${stringify(slug).trim()}
  name: ${JSON.stringify(input.name)}
defaults:
  createdBy: ${JSON.stringify(input.by)}
facts: []
rounds: []
agreements: []
research: []
`,
  );
  return { id, file };
}

/** Creates research/sources/<id>.yaml with every permission `unknown` (treated as denied). */
export function addSource(
  root: string,
  input: Record<"url" | "kind" | "tier" | "publisher" | "title", string> & {
    publishedOn?: string | null;
  },
): { id: string; file: string } {
  const url = canonicalUrl(input.url);
  const id = sourceIdForUrl(url);
  const file = join(root, "sources", `${id}.yaml`);
  if (existsSync(file)) throw new AuthoringError(`source ${id} already exists for ${url}`);
  if (existsSync(root)) {
    const dup = existing(root).sources.find((s) => canonicalUrl(s.url) === url);
    if (dup) throw new AuthoringError(`source ${dup.id} already points at ${url}`);
  }
  const { id: _id, ...body } = Source.parse({
    ...input,
    id,
    tier: Tier.parse(input.tier),
    url,
    publishedOn: input.publishedOn ?? null,
    retrievedAt: new Date().toISOString(),
    originGroup: `og:${id}`,
    textSha256: null,
    permissions: {},
    captures: [],
    availability: "unknown",
  });
  mkdirSync(join(root, "sources"), { recursive: true });
  const doc = new Document(body);
  doc.commentBefore =
    " Permissions stay `unknown` (= denied) until a human reads the site's terms and records them.";
  writeFileSync(file, doc.toString());
  return { id, file };
}

/** Appends a research-ledger entry to research/orgs/<slug>.yaml, preserving the file's comments. */
export function appendLedger(
  root: string,
  slug: string,
  input: Record<"topic" | "outcome" | "by", string> & {
    sourcesSearched: string[];
    at?: string;
    nextReview?: string | null;
  },
): void {
  const file = join(root, "orgs", `${slug}.yaml`);
  if (!existsSync(file)) throw new AuthoringError(`orgs/${slug}.yaml not found`);
  const entry = ResearchAttempt.omit({ id: true, subjectId: true }).parse({
    ...input,
    at: input.at ?? localDate(),
    nextReview: input.nextReview ?? null,
  });
  editYaml(file, (doc) => appendToList(file, doc, "research", entry));
}
