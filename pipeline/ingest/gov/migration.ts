import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Agreement } from "../../../src/domain/schema/corpus";
import { canonicalJson } from "../../compile/hash";
import { decimal } from "./audit";
import {
  externalValues,
  identityTokens,
  numberSystem,
  partyScope,
  reconcileNumbers,
  type AgreementIdentity,
} from "./identity";
import { byId, compare, digest, parseLocator } from "./locators";
import { earliest, unique } from "./util";

export const ALIAS_FILE = "_gov-linkage-aliases.json";
const AliasManifest = z.object({
  version: z.literal(1),
  aliases: z.array(
    z.object({
      from: z.string().min(1),
      to: z.array(z.string().min(1)).min(1),
      reason: z.string(),
    }),
  ),
});
export type Alias = z.infer<typeof AliasManifest>["aliases"][number];
export function readAliases(root: string): Alias[] {
  const file = join(root, ALIAS_FILE);
  if (!existsSync(file)) return [];
  const { aliases } = AliasManifest.parse(JSON.parse(readFileSync(file, "utf8")));
  for (const alias of aliases) resolveAlias(alias.from, aliases);
  return aliases;
}
export function resolveAlias(id: string, aliases: Alias[], path: string[] = []): string[] {
  if (path.includes(id)) throw new Error(`Alias cycle: ${[...path, id].join(" -> ")}`);
  const [entry, duplicate] = aliases.filter((a) => a.from === id);
  if (duplicate) throw new Error(`Duplicate alias source: ${id}`);
  if (!entry) return [id];
  if (!entry.to.length) throw new Error(`Empty alias target: ${id}`);
  return unique(
    entry.to.flatMap((to) => (to === id ? [id] : resolveAlias(to, aliases, [...path, id]))),
  ).sort(compare);
}

/** A collision is a review candidate, not permission to overwrite or merge. */
export function existingIdentityMatches(
  a: Agreement,
  existing: Agreement[],
  aliases: Alias[],
): string[] {
  const targets = resolveAlias(a.id, aliases);
  const scope = partyScope(a);
  const tokens = new Set(identityTokens(a));
  const system = numberSystem(a);
  const numbers = new Set(externalValues(a, system));
  return existing
    .filter(
      (b) =>
        a.id === b.id ||
        (scope === partyScope(b) &&
          (targets.includes(b.id) ||
            identityTokens(b).some((t) => tokens.has(t)) ||
            externalValues(b, system).some((n) => numbers.has(n)))),
    )
    .map((b) => b.id)
    .sort();
}

type Action =
  "new" | "update" | "split" | "merge" | "existing_merge" | "unchanged" | "missing" | "candidate";
export type MigrationPlan = ReturnType<typeof planMigration>;

/** What one evidence entry and its disclosed row state, however the amounts are written. */
function rowKey(a: Agreement, i: number): string | null {
  const { sourceId, locator } = a.evidence[i]!;
  const fields = parseLocator(locator);
  const row = a.disclosureRows[i];
  if (!row || !fields?.get("ref_number") || !fields.has("amendment_number")) return null;
  return canonicalJson({
    ...row,
    originalValue: decimal(row.originalValue),
    amendmentValue: decimal(row.amendmentValue),
    totalValue: decimal(row.totalValue),
    source: [sourceId, fields.get("ref_number"), fields.get("amendment_number")],
  });
}
/** Existing researched merge is evidence of identity, not proof of any fresh component or amount. */
function refreshMerge(old: Agreement, incoming: Agreement[]): Agreement | null {
  const stillStated = (valuesOf: (a: Agreement) => unknown[]) => {
    const stated = new Set(incoming.flatMap(valuesOf).map(canonicalJson));
    return valuesOf(old).every((value) => stated.has(canonicalJson(value)));
  };
  const sameTerms = (a: Agreement) =>
    a.type === old.type &&
    a.currency === old.currency &&
    a.repayability === old.repayability &&
    a.programId === old.programId;
  if (
    old.review !== null ||
    old.verification !== "proposed" ||
    old.evidence.length !== old.disclosureRows.length ||
    old.allocations.length ||
    old.valueStatements.length ||
    old.startOn !== earliest(incoming.map((a) => a.startOn)) ||
    !stillStated((a) => [a.title]) ||
    !stillStated((a) => a.parties) ||
    !stillStated((a) => a.externalIds) ||
    !incoming.every(sameTerms)
  )
    return null;
  const rows = incoming.flatMap((a) =>
    a.evidence.map((evidence, i) => [rowKey(a, i), evidence] as const),
  );
  const evidenceByKey = new Map(rows);
  const keys = old.evidence.map((_, i) => rowKey(old, i));
  const oneToOne =
    rows.length === keys.length &&
    new Set(keys).size === keys.length &&
    keys.every((key) => key !== null && evidenceByKey.has(key));
  // Only row locators are refreshed. Preserve the owner's researched ordering and economics.
  return oneToOne ? { ...old, evidence: keys.map((key) => evidenceByKey.get(key)!) } : null;
}

function actionFor(before: number, next: number): Action {
  if (!before) return "new";
  if (!next) return "missing";
  if (before > 1 && next === 1) return "merge";
  return before === 1 && next > 1 ? "split" : "update";
}
const hashes = (rows: Agreement[]) => Object.fromEntries(rows.map((a) => [a.id, digest(a)]));

export function planMigration(
  existing: Agreement[],
  incoming: Agreement[],
  identities: AgreementIdentity[] = [],
  previousAliases: Alias[] = [],
) {
  for (const a of previousAliases) resolveAlias(a.from, previousAliases);
  const old = [...existing].sort(byId);
  const fresh = [...incoming].sort(byId);
  const freshIds = new Set(fresh.map((a) => a.id));
  if (new Set(old.map((a) => a.id)).size !== old.length || freshIds.size !== fresh.length)
    throw new Error("Duplicate agreement IDs in migration inputs");
  if (fresh.some((a) => a.verification !== "proposed" || a.review !== null))
    throw new Error("Migration inputs must be plain proposals");
  // Existing-only records survive apply, so they must participate in collision detection.
  const { cases } = reconcileNumbers([...old.filter((a) => !freshIds.has(a.id)), ...fresh]);
  const held = new Set(cases.flatMap((c) => c.ids));
  const legacyIds = new Map(identities.map((i) => [i.id, i.legacyIds]));

  // Agreements that may be the same one are put in the same component.
  const components = new Map(
    [...fresh.map((a) => `new:${a.id}`), ...old.map((a) => `old:${a.id}`)].map((node) => [
      node,
      new Set([node]),
    ]),
  );
  const connect = (a: string, b: string) => {
    const merged = components.get(a)!;
    for (const node of components.get(b)!) components.set(node, merged.add(node));
  };
  const possibleCorrections = new Set<string>();
  const oldFacts = old.map((a) => ({
    id: a.id,
    scope: partyScope(a),
    tokens: new Set(identityTokens(a)),
  }));
  for (const b of fresh) {
    const scope = partyScope(b);
    const tokens = identityTokens(b);
    const legacy = legacyIds.get(b.id) ?? [];
    const aliasTargets = resolveAlias(b.id, previousAliases);
    const legacyTargets = new Set(legacy.flatMap((id) => resolveAlias(id, previousAliases)));
    for (const a of oldFacts) {
      const known =
        a.id === b.id ||
        (a.scope === scope &&
          (legacy.includes(a.id) || tokens.some((token) => a.tokens.has(token))));
      const throughAlias = !known && a.scope === scope && legacyTargets.has(a.id);
      if (throughAlias) possibleCorrections.add(b.id);
      if (known || throughAlias || (a.scope === scope && aliasTargets.includes(a.id)))
        connect(`old:${a.id}`, `new:${b.id}`);
    }
  }

  const changes = [];
  const replacements: Agreement[] = [];
  const handled = new Set<string>();
  const aliasMap = new Map(previousAliases.map((a) => [a.from, a]));
  const setAlias = (from: string, to: string[], reason: string) =>
    aliasMap.set(from, { from, to: unique(to).sort(compare), reason });
  const inOrder = [...components].sort(([a], [b]) => compare(a, b)).map(([, members]) => members);
  for (const members of new Set(inOrder)) {
    const before = old.filter((a) => members.has(`old:${a.id}`));
    const next = fresh.filter((a) => members.has(`new:${a.id}`));
    let after = next;
    let action = actionFor(before.length, next.length);
    let reason = "Scoped agreement identity and explicit legacy-ID mapping";
    const hold = (why: string) => {
      action = "candidate";
      reason = why;
    };
    if (action === "split" && before[0]!.family === "grant_contribution") {
      const refreshed = refreshMerge(before[0]!, next);
      if (refreshed) {
        after = [refreshed];
        action = "existing_merge";
        reason =
          "Every source reference/amendment and amount matches an existing researched merge; preserve canonical ID and history";
      } else
        hold(
          "Possible existing merge has new, missing or conflicting rows; human reconciliation required",
        );
    } else if (before.length > 1 && next.length > 1)
      hold("Many-to-many identity change requires explicit human reconciliation");
    if (action !== "existing_merge" && next.some((a) => held.has(a.id)))
      hold("Unresolved shared-number reconciliation; no sum or automatic merge");
    if (next.some((a) => possibleCorrections.has(a.id)))
      hold(
        "Changed row fingerprint shares a prior batch alias; possible correction or new component, never automatic insertion",
      );
    if (before.length && next.length && new Set([...before, ...next].map(partyScope)).size > 1)
      hold("Existing ID changes legal-party scope; explicit human reconciliation required");
    if (before.length && canonicalJson(before) === canonicalJson(after)) action = "unchanged";

    let fields = ["grouping", "id", "disclosureRows", "evidence"];
    if (action === "unchanged") fields = [];
    else if (before.length === 1 && after.length === 1) {
      const recorded = new Map(Object.entries(before[0]!));
      fields = Object.entries(after[0]!)
        .filter(([field, value]) => canonicalJson(recorded.get(field)) !== canonicalJson(value))
        .map(([field]) => field)
        .sort(compare);
    }
    const blocked = before.some((a) => a.review !== null || a.verification !== "proposed");
    const newIds = after.map((a) => a.id);
    changes.push({
      oldIds: before.map((a) => a.id),
      newIds,
      action,
      reason,
      fields,
      blocked,
      beforeHashes: hashes(before),
      afterHashes: hashes(after),
    });
    if (blocked || action === "candidate" || action === "missing") {
      for (const a of before) setAlias(a.id, [a.id], "unchanged; migration withheld");
      continue;
    }
    replacements.push(...after);
    for (const a of before) setAlias(a.id, newIds, reason);
    for (const b of next) {
      handled.add(b.id);
      setAlias(b.id, newIds.includes(b.id) ? [b.id] : newIds, reason);
      for (const legacy of legacyIds.get(b.id) ?? [])
        if (!before.some((a) => a.id === legacy))
          setAlias(
            legacy,
            [...(aliasMap.get(legacy)?.to ?? []), ...newIds],
            "deterministic legacy grouping-key mapping",
          );
    }
  }
  const aliases = [...aliasMap.values()].sort((a, b) => compare(a.from, b.from));
  for (const a of aliases) resolveAlias(a.from, aliases);
  const payload = {
    version: 1 as const,
    inputHash: digest({
      existing: old,
      incoming: fresh,
      identities: [...identities].sort(byId),
      previousAliases,
    }),
    changes: changes.sort((a, b) =>
      compare(
        canonicalJson(a.oldIds.length ? a.oldIds : a.newIds),
        canonicalJson(b.oldIds.length ? b.oldIds : b.newIds),
      ),
    ),
    replacements: replacements.sort(byId),
    aliases,
    reviewedIds: old.filter((a) => a.review !== null).map((a) => a.id),
    cases: cases.filter((c) => !c.ids.every((id) => handled.has(id))),
  };
  return { ...payload, hash: digest(payload) };
}
