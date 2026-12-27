import { expect, it } from "vitest";
import { datasetFlag } from "./util";

it("refuses --data without a folder instead of using the newest dataset", () => {
  expect(() => datasetFlag(["ref", "--data"])).toThrow(TypeError);
});
