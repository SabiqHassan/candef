/**
 * Triage stage of grant-ask: a judge reads every company profile and says whether the company
 * plausibly has a defence, security or space link (yes, no or unsure, one short reason). No topic
 * filter decides what the judge sees. The safety net (signals.ts) means a "no" can never remove a
 * company that carries a structured defence signal.
 *
 * The judge is pluggable: a person or a Claude session (manual files), or a model client (api.ts,
 * refuses without a key and a spending cap). Results are leads under research-cache/ only.
 */
import { groupBy, latestBy } from "../../../../src/domain/collections";
import { sha256 } from "../../../compile/hash";
import type { CompanyProfile } from "./profiles";
import { safetyNetSignals, type KnownNumbers } from "./signals";
import { money } from "./util";

export type Verdict = "yes" | "no" | "unsure";

export const TRIAGE_INSTRUCTIONS = `For each company profile, answer one question:

Does this company plausibly have a defence, security or space link?

Use only the profile text. Do not use outside knowledge of the company.

Answer with exactly one of:
- yes: the profile shows a clear defence, security, space or dual-use link (for example a National Defence program or contract, a space agency program, a security product, or a defence-technology business).
- no: nothing in the profile points to defence, security or space (for example a farm, a restaurant, a general software firm with no defence program).
- unsure: some signal, but not enough to say. Prefer unsure over no when in doubt.

Output format, one line per company, nothing else:
NNN | yes|no|unsure | one short reason (max 15 words)`;

const threeDigits = (n: number) => String(n).padStart(3, "0");

/** The text a judge reads for one company. Deterministic: the same profile gives the same text. */
export function formatProfile(p: CompanyProfile, n: number): string {
  const where = [p.cities.join(", "), p.provinces.join(", ")].filter(Boolean).join(" ");
  const facts = [
    `${p.grantCount} grant(s)`,
    p.contractCount && `${p.contractCount} contract(s)`,
    p.firstDate && `${p.firstDate} to ${p.lastDate}`,
  ].filter(Boolean);
  // Identical rows (same programme, title and description) are shown once with a count: a profile
  // repeating one standard payment 24 times adds no information after the first.
  const groups = groupBy(p.lines, (l) =>
    JSON.stringify([l.kind, l.department, l.programme, l.title, l.description, l.value]),
  );
  const rows = [...groups.values()].map((same) => {
    const l = same[0]!;
    const last = latestBy(same, (x) => x.date)!.date;
    const when = same.length > 1 ? `${l.date} to ${last}, ${same.length} times` : l.date;
    const what =
      l.kind === "contract"
        ? [l.description.slice(0, 120), l.value ? money(l.value) : ""]
        : [l.programme.slice(0, 70), l.title.slice(0, 110), l.description.slice(0, 160)];
    return `  - ${[l.kind, when, l.department.slice(0, 50), ...what].filter(Boolean).join(" | ")}`;
  });
  return [`[${threeDigits(n)}] ${p.name} | ${where || "?"} | ${facts.join(", ")}`, ...rows].join(
    "\n",
  );
}

export const profileHash = (p: CompanyProfile): string => sha256(formatProfile(p, 0)).slice(0, 16);

export interface TriageLine {
  n: number;
  verdict: Verdict;
  reason: string;
}

/** Verdict lines as the judge writes them and `parseVerdictLines` reads them, in order. */
export const formatVerdictLines = (lines: TriageLine[]): string =>
  [...lines]
    .sort((a, b) => a.n - b.n)
    .map((l) => `${threeDigits(l.n)} | ${l.verdict} | ${l.reason}\n`)
    .join("");

/** Removes the markdown links "[text](url)" that some chat tools append to every line as citations. */
export const stripMarkdownLinks = (text: string) => text.replace(/\[[^]*?\]\([^]*?\)/g, "");

/** Parses `NNN | yes|no|unsure | reason`; ignores blank lines; throws on anything else. */
export function parseVerdictLines(text: string): TriageLine[] {
  return text
    .split(/\r?\n/)
    .map((raw) => stripMarkdownLinks(raw).trim())
    .filter(Boolean)
    .map((line) => {
      const m = /^(\d{1,6}) \| (yes|no|unsure) \| (.+)$/.exec(line);
      if (!m) throw new Error(`unparseable verdict line: ${line.slice(0, 80)}`);
      return { n: Number(m[1]), verdict: m[2] as Verdict, reason: m[3]!.trim() };
    });
}

/**
 * Combines a judgement with the safety net. A "no" never removes a company with a signal, and a
 * missing answer is "unsure", never "no": an unanswered company must stay in play.
 */
export function finalise(
  p: CompanyProfile,
  answer: Pick<TriageLine, "verdict" | "reason"> | undefined,
  judge: string,
  known?: KnownNumbers,
) {
  const { verdict, reason } = answer ?? { verdict: "unsure", reason: "no answer from judge" };
  const signals = safetyNetSignals(p, known);
  const dropped = signals.length ? "kept_by_safety_net" : "out";
  return {
    key: p.key,
    name: p.name,
    businessNumber: p.businessNumber,
    verdict,
    reason,
    signals,
    /** Always empty; kept so that saved triage files keep one shape. */
    notes: [],
    /** in = on the lead list; out = judged no and no safety-net signal. */
    status: verdict === "no" ? dropped : "in",
    profileHash: profileHash(p),
    judge,
  };
}
export type TriageRecord = ReturnType<typeof finalise>;

/** Judges a batch; an answer carries the number of the profile it is about. */
export interface TriageJudge {
  readonly name: string;
  judgeBatch(profiles: { n: number; text: string }[]): Promise<TriageLine[]>;
}

export async function runTriage(
  profiles: CompanyProfile[],
  judge: TriageJudge,
  opts: {
    batchSize: number;
    known?: KnownNumbers;
    /** Records already judged with an identical profile are reused and cost nothing. */
    cache?: ReadonlyMap<string, TriageRecord>;
    /** Called after every batch with the records finished so far, so a run can save its progress. */
    onBatch?: (done: number, total: number, soFar: TriageRecord[]) => void;
  },
): Promise<TriageRecord[]> {
  const { batchSize, known, cache, onBatch } = opts;
  const results = new Map<string, TriageRecord>();
  const todo = profiles.filter((p) => {
    const hit = cache?.get(p.key);
    if (!hit || hit.profileHash !== profileHash(p) || hit.judge !== judge.name) return true;
    results.set(p.key, finalise(p, hit, judge.name, known));
    return false;
  });
  for (let i = 0; i < todo.length; i += batchSize) {
    const batch = todo.slice(i, i + batchSize);
    const lines = await judge.judgeBatch(
      batch.map((p, j) => ({ n: j + 1, text: formatProfile(p, j + 1) })),
    );
    const answers = new Map(lines.map((l) => [l.n, l]));
    batch.forEach((p, j) => results.set(p.key, finalise(p, answers.get(j + 1), judge.name, known)));
    onBatch?.(i + batch.length, todo.length, [...results.values()]);
  }
  return profiles.map((p) => results.get(p.key)!);
}
