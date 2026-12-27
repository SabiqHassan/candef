import { mkdir, readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { canonicalJson } from "../../compile/hash";
import { assertOutputPath } from "./cli";
import { writeReviewOutputs } from "./output";
import { applyMigrationBundle, createMigrationBundle, renderMigration } from "./reconcile";
import type { MigrationBundle } from "./reconcile";
import { runAsScript } from "./util";

export async function runReconcile(args: string[]): Promise<MigrationBundle> {
  const { values } = parseArgs({
    args,
    options: {
      research: { type: "string" },
      imported: { type: "string" },
      out: { type: "string" },
      apply: { type: "boolean", default: false },
      plan: { type: "string" },
      "expect-hash": { type: "string" },
    },
  });
  const { research, imported, out, apply, plan, "expect-hash": expectedHash } = values;
  if (!out) throw new Error("Supply --out research-cache/<directory>");
  const output = await assertOutputPath(out);
  if (!output.split(/[\\/]/).includes("research-cache"))
    throw new Error("Output must be inside research-cache/");
  if (apply) {
    if (!plan || !expectedHash || research || imported)
      throw new Error("Apply requires --plan and --expect-hash; paths come from the reviewed plan");
    const bundle = JSON.parse(await readFile(plan, "utf8")) as MigrationBundle;
    await applyMigrationBundle(bundle, expectedHash, output);
    return bundle;
  }
  if (!research || !imported || plan || expectedHash)
    throw new Error("Dry run requires --research and --imported");
  const bundle = await createMigrationBundle(research, imported);
  await mkdir(output, { recursive: true });
  await writeReviewOutputs(output, {
    ".gitignore": "*\n",
    "migration.json": canonicalJson(bundle) + "\n",
    "migration.md": renderMigration(bundle),
  });
  return bundle;
}
runAsScript(import.meta.url, async (args) => {
  const { hash, plan } = await runReconcile(args);
  console.log(
    `Migration ${hash}: ${plan.changes.length} components; ${plan.reviewedIds.length} reviewed records.`,
  );
});
