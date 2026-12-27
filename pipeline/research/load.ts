/**
 * Research corpus loader (M3-A2): compact authoring YAML in `research/` → canonical `Corpus`.
 *
 * Authoring layout (documented in research/README.md):
 *   taxonomy.yaml        TaxonomyNode[]
 *   programs.yaml        Program[]
 *   sources/<id>.yaml    one Source (id defaults to the file name)
 *   orgs/<slug>.yaml     { org, defaults?, facts?, rounds?, agreements?, acquisitions?, research? }
 *
 * Conveniences, all expanded here so the compiler only ever sees canonical records:
 *   - `src: ["sourceId#locator", …]` → `evidence` (object form `{ source, locator, quality }` too);
 *     `sourceId@captureId#locator` (object form `capture`) records the capture the locator was read in;
 *   - per-file `defaults` for createdBy / verification / epistemic (verification defaults to
 *     `proposed`: nothing is ever verified implicitly);
 *   - subject/company IDs implied by the file's org; assertion and ledger IDs derived from content;
 *   - integer money written as a YAML number is accepted and stored as a decimal string.
 *
 * Review blocks are passed through untouched; only `candef review` writes them.
 */
import { hash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
import type { ZodType } from "zod";
import {
  Acquisition,
  Agreement,
  Assertion,
  Corpus,
  FinancingRound,
  Organization,
  Program,
  ResearchAttempt,
  Source,
  TaxonomyNode,
} from "../../src/domain/schema/corpus";
import { writeFileAtomic } from "../atomic";
import { canonicalJson } from "../compile/hash";

type Path = (string | number)[];

/** Where a canonical record was authored: file (relative to research/) and YAML path in it. */
export interface Origin {
  file: string;
  path: Path;
}

export interface LoadResult {
  corpus: Corpus | null;
  issues: { file: string; path: string; message: string }[];
  files: number;
  /** Record ID → authored location (assertions, rounds, agreements, acquisitions, sources, orgs). */
  origins: Map<string, Origin>;
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const hash16 = (s: string) => hash("sha256", s).slice(0, 16);

/** Paths of fields present in `raw` but missing from the parsed `out` (dropped by Zod). */
function unknownFields(raw: unknown, out: unknown, at: Path = []): Path[] {
  if (Array.isArray(raw) && Array.isArray(out))
    return raw.flatMap((v, i) => unknownFields(v, out[i], [...at, i]));
  if (!isObj(raw) || !isObj(out)) return [];
  return Object.keys(raw).flatMap((k) =>
    k in out ? unknownFields(raw[k], out[k], [...at, k]) : [[...at, k]],
  );
}

/**
 * Parsing YAML is ~99% of load time and linear in size (about 1 MB/s: 20 s for 6,900 files). Past
 * `CACHE_MIN_FILES` files a parse cache, keyed by file content and the YAML library version, makes
 * an unchanged corpus load in a fraction of that. Small corpora and most tests never reach it.
 *
 * The cache must be invisible: a parsed document is only stored when it survives a JSON round trip
 * unchanged (no -0, NaN, dates, undefined), failed parses are never stored, and the loader never
 * mutates a parsed document. `CANDEF_PARSE_CACHE=off` (or `parseCache: "off"`) turns it off for
 * debugging; the cache file is disposable and any problem reading it means a plain parse.
 */
const CACHE_MIN_FILES = 500;
const CACHE_FORMAT = 1;
const yamlVersion = (createRequire(import.meta.url)("yaml/package.json") as { version: string })
  .version;

class ParseCache {
  private saved: Record<string, { h: string; doc: unknown } | undefined> = {};
  /** What this run used: deleted files and failed parses drop out by themselves. */
  private readonly used: typeof this.saved = {};
  private parsedAny = false;

  constructor(private readonly file: string) {
    try {
      const { format, yaml, entries } = JSON.parse(readFileSync(file, "utf8"));
      if (format === CACHE_FORMAT && yaml === yamlVersion && isObj(entries))
        this.saved = entries as typeof this.saved;
    } catch {
      // No cache yet, or unreadable: start empty.
    }
  }

  parse(rel: string, text: string): unknown {
    const h = hash16(text);
    const hit = this.saved[rel];
    if (hit?.h === h) {
      this.used[rel] = hit;
      return hit.doc;
    }
    const doc = parseYaml(text);
    if (isDeepStrictEqual(JSON.parse(JSON.stringify(doc)), doc)) {
      this.used[rel] = { h, doc };
      this.parsedAny = true;
    }
    return doc;
  }

  save() {
    if (!this.parsedAny && Object.keys(this.used).length === Object.keys(this.saved).length) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const cache = { format: CACHE_FORMAT, yaml: yamlVersion, entries: this.used };
      writeFileAtomic(this.file, JSON.stringify(cache));
    } catch {
      // A cache that cannot be written only costs time.
    }
  }
}

const parseYaml = (text: string): unknown => parse(text, { uniqueKeys: true });

const MONEY_KEYS = new Set(["amount", "originalValue", "amendmentValue", "totalValue"]);

/** Numbers written for money fields become decimal strings; everything else is left alone. */
function coerceMoney(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(coerceMoney);
  if (!isObj(v)) return v;
  return Object.fromEntries(
    Object.entries(v).map(([k, val]) => [
      k,
      MONEY_KEYS.has(k) && Number.isFinite(val) ? String(val) : coerceMoney(val),
    ]),
  );
}

/** The fields a record keeps as written: `src` and `subject` are shorthand, expanded separately. */
function strip({ src: _src, subject: _subject, ...rest }: Obj): Obj {
  return rest;
}

/**
 * A child record (disclosure, participation) inherits authorship, state and sources from its
 * round, but NEVER its review: approvals are hash-bound to exactly one record.
 */
function inherit(parent: Obj, child: Obj): Obj {
  return {
    createdBy: child.createdBy ?? parent.createdBy,
    verification: child.verification ?? parent.verification,
    epistemic: child.epistemic ?? parent.epistemic,
    src: child.src ?? (child.evidence === undefined ? parent.src : undefined),
    evidence: child.evidence,
    review: child.review,
  };
}

class ResearchLoader {
  private readonly issues: LoadResult["issues"] = [];
  private readonly origins = new Map<string, Origin>();
  private file = "";
  private files = 0;
  private cache: ParseCache | undefined;
  private readonly corpus: Corpus = {
    schemaVersion: "0.3",
    isDemo: false,
    taxonomy: [],
    sources: [],
    organizations: [],
    assertions: [],
    rounds: [],
    agreements: [],
    acquisitions: [],
    programs: [],
    research: [],
  };

  constructor(
    private readonly root: string,
    private readonly parseCache = process.env.CANDEF_PARSE_CACHE,
  ) {}

  private issue(path: Path, message: string) {
    this.issues.push({ file: this.file, path: path.join("."), message });
  }

  private readYaml(abs: string): unknown {
    this.files++;
    this.file = relative(this.root, abs).replace(/\\/g, "/");
    try {
      const text = readFileSync(abs, "utf8");
      return this.cache ? this.cache.parse(this.file, text) : parseYaml(text);
    } catch (e) {
      this.issue([], `YAML parse error: ${(e as Error).message.split("\n")[0]}`);
      return undefined;
    }
  }

  /** A file that must hold one mapping. */
  private readMapping(abs: string, what: string): Obj | null {
    const doc = this.readYaml(abs);
    if (isObj(doc)) return doc;
    if (doc !== undefined) this.issue([], `${what} file must be a mapping`);
    return null;
  }

  /**
   * Parses one record with Zod, reports every issue with its path inside the file, and files the
   * record in its corpus list. Zod drops fields it does not know, so a misspelt field
   * (`verifcation:`) would vanish silently: any field present in the input but absent from the
   * parsed record is reported as unknown, and the record is rejected.
   */
  private add<T extends { id: string }>(
    schema: ZodType<T>,
    list: T[],
    value: unknown,
    path: Path,
  ): T | null {
    const r = schema.safeParse(value);
    const problems = r.success
      ? unknownFields(value, r.data).map((p) => ({ path: p, message: "unknown field (misspelt?)" }))
      : r.error.issues.map((i) => ({ path: i.path.map(String), message: i.message }));
    for (const p of problems) this.issue([...path, ...p.path], p.message);
    if (!r.success || problems.length) return null;
    list.push(r.data);
    this.origins.set(r.data.id, { file: this.file, path });
    return r.data;
  }

  /** `src` shorthand → Evidence[]; keeps an explicit `evidence` array. */
  private evidence(rec: Obj, path: Path): unknown[] {
    if (rec.src === undefined) return Array.isArray(rec.evidence) ? rec.evidence : [];
    if (!Array.isArray(rec.src)) {
      this.issue([...path, "src"], "src must be a list");
      return [];
    }
    return rec.src.map((s: unknown, i) => {
      if (typeof s === "string") {
        const at = s.indexOf("#");
        if (at <= 0) this.issue([...path, "src", i], `"${s}" needs the form sourceId#locator`);
        // `sourceId@captureId#locator` binds the evidence to the capture it was read in.
        const [sourceId, captureId] = s.slice(0, Math.max(at, 0)).split("@");
        return { sourceId, locator: s.slice(at + 1), ...(captureId ? { captureId } : {}) };
      }
      if (isObj(s))
        return {
          sourceId: s.source,
          locator: s.locator ?? "",
          locatorQuality: s.quality,
          ...(s.capture ? { captureId: s.capture } : {}),
        };
      this.issue([...path, "src", i], "src entries are 'sourceId#locator' strings or objects");
      return { sourceId: "", locator: "" };
    });
  }

  /** Provenance envelope: record fields override file defaults; verification defaults to proposed. */
  private provenance(rec: Obj, defaults: Obj, path: Path) {
    const createdBy = rec.createdBy ?? defaults.createdBy;
    if (createdBy === undefined)
      this.issue(path, "createdBy is required (set it in `defaults` or on the record)");
    return {
      epistemic: rec.epistemic ?? defaults.epistemic ?? "sourced_fact",
      verification: rec.verification ?? defaults.verification ?? "proposed",
      evidence: this.evidence(rec, path),
      review: rec.review ?? null,
      createdBy,
    };
  }

  private list(doc: Obj, key: string): Obj[] {
    const v = doc[key] ?? [];
    if (!Array.isArray(v)) {
      this.issue([key], "must be a list");
      return [];
    }
    return v.filter((x, i) => {
      if (!isObj(x)) this.issue([key, i], "must be a mapping");
      return isObj(x);
    });
  }

  load(): LoadResult {
    const { corpus, root } = this;
    if (!existsSync(root)) this.issue([], `research directory not found: ${root}`);
    const sourceFiles = yamlFiles(join(root, "sources"));
    const orgFiles = yamlFiles(join(root, "orgs"));
    if (this.parseCache !== "off" && sourceFiles.length + orgFiles.length >= CACHE_MIN_FILES)
      this.cache = new ParseCache(
        join(dirname(root), "research-cache", "yaml-parse", `${hash16(root)}.json`),
      );

    this.loadList("taxonomy.yaml", TaxonomyNode, corpus.taxonomy);
    this.loadList("programs.yaml", Program, corpus.programs);
    for (const abs of sourceFiles) {
      const doc = this.readMapping(abs, "a source");
      if (doc) this.add(Source, corpus.sources, { id: basename(abs, ".yaml"), ...doc }, []);
    }
    for (const abs of orgFiles) {
      const doc = this.readMapping(abs, "an organization");
      if (doc) this.loadOrg(coerceMoney(doc) as Obj);
    }
    this.cache?.save();
    return {
      corpus: this.issues.length ? null : corpus,
      issues: this.issues,
      files: this.files,
      origins: this.origins,
    };
  }

  private loadList<T extends { id: string }>(name: string, schema: ZodType<T>, list: T[]) {
    const abs = join(this.root, name);
    if (!existsSync(abs)) return;
    const doc = this.readYaml(abs) ?? [];
    if (Array.isArray(doc)) doc.forEach((item, i) => this.add(schema, list, item, [i]));
    else this.issue([], "must be a list");
  }

  private loadOrg(doc: Obj) {
    const { corpus } = this;
    const org = this.add(
      Organization,
      corpus.organizations,
      { isDemo: false, ...(doc.org as Obj) },
      ["org"],
    );
    if (!org) return;
    const defaults = isObj(doc.defaults) ? doc.defaults : {};

    this.list(doc, "facts").forEach((f, i) => {
      const path = ["facts", i];
      const subjectId = f.subject ?? org.id;
      const provenance = this.provenance(f, defaults, path);
      const content = {
        subjectId,
        predicate: f.predicate,
        value: f.value ?? null,
        sources: provenance.evidence.map((e) => (e as { sourceId: string }).sourceId).sort(),
      };
      const id = f.id ?? `asr_${hash16(canonicalJson(content))}`;
      this.add(Assertion, corpus.assertions, { ...strip(f), subjectId, ...provenance, id }, path);
    });

    this.list(doc, "rounds").forEach((r, i) => {
      const path = ["rounds", i];
      if (!r.id) this.issue(path, "a round needs an explicit id (fin_…)");
      const children = (key: string, idOf: (child: Obj, j: number) => Obj) =>
        (Array.isArray(r[key]) ? r[key] : []).map((child: unknown, j) =>
          isObj(child)
            ? {
                ...strip(child),
                ...idOf(child, j),
                ...this.provenance(inherit(r, child), defaults, [...path, key, j]),
              }
            : child,
        );
      const disclosures = children("disclosures", (d, j) => ({ id: d.id ?? `${r.id}_d${j + 1}` }));
      const participations = children("participations", () => ({}));
      const provenance = this.provenance(r, defaults, path);
      const round = { ...strip(r), companyId: r.companyId ?? org.id, ...provenance };
      this.add(FinancingRound, corpus.rounds, { ...round, disclosures, participations }, path);
    });

    const addExplicit = <T extends { id: string }>(key: string, schema: ZodType<T>, list: T[]) =>
      this.list(doc, key).forEach((a, i) => {
        const path = [key, i];
        if (!a.id) this.issue(path, `an ${key.slice(0, -1)} needs an explicit id`);
        const record: Obj = { ...strip(a), ...this.provenance(a, defaults, path) };
        if (Array.isArray(a.valueStatements))
          record.valueStatements = a.valueStatements.map((v: unknown, j) =>
            isObj(v)
              ? { ...strip(v), evidence: this.evidence(v, [...path, "valueStatements", j]) }
              : v,
          );
        this.add(schema, list, record, path);
      });
    addExplicit("agreements", Agreement, corpus.agreements);
    addExplicit("acquisitions", Acquisition, corpus.acquisitions);

    this.list(doc, "research").forEach((r, i) => {
      const subjectId = r.subjectId ?? org.id;
      const id = r.id ?? `rsh_${hash16(`${subjectId}|${r.topic}|${r.at}`)}`;
      this.add(ResearchAttempt, corpus.research, { ...r, subjectId, id }, ["research", i]);
    });
  }
}

function yamlFiles(dir: string): string[] {
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".yaml") && !f.startsWith("_"))
    .sort()
    .map((f) => join(dir, f));
}

export function loadResearchCorpus(
  root: string,
  options: { parseCache?: "auto" | "off" } = {},
): LoadResult {
  return new ResearchLoader(root, options.parseCache).load();
}

/**
 * Publish and approval paths (build:research, apply-decisions) never read the parse
 * cache: an entry forged with the right content hash would otherwise be trusted (BACKLOG item 4).
 */
export function loadResearchCorpusUncached(root: string): LoadResult {
  return loadResearchCorpus(root, { parseCache: "off" });
}
