import { expect, it } from "vitest";
import { canonicalJson, sha256 } from "../compile/hash";
import { generateDemoCorpus } from "../demo/generate";
import { generateStressCorpus } from "./stress";

/**
 * The fictional corpora are pinned byte for byte: demo ids decide public addresses, and each record
 * carries its review hash, so this also pins what an approval covers for every record type (a
 * change there would silently void the owner's approvals of real records).
 */
it.each([
  [
    "demo",
    () => generateDemoCorpus(),
    "b14e242f73595509660fe621d37b19cc2e9e239d617ab84f9557dc7a0ca8f301",
  ],
  [
    "stress",
    () => generateStressCorpus({ companies: 150 }).corpus,
    "cd4e919079076ac80eadbf9f7356203946d363eb0719eb9742aeeb625f19d01c",
  ],
])("the %s corpus and its review hashes never change", (_name, corpus, expected) => {
  expect(sha256(canonicalJson(corpus()))).toBe(expected);
});
