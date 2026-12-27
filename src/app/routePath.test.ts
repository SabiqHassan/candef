import { describe, expect, it } from "vitest";
import { routePath } from "./routePath";

describe("routePath", () => {
  it("strips the folder the public site lives in", () => {
    expect(routePath("/candef/", "/candef/")).toBe("/");
    expect(routePath("/candef", "/candef/")).toBe("/");
    expect(routePath("/candef/leads", "/candef/")).toBe("/leads");
  });
  it("leaves other addresses and a root site alone", () => {
    expect(routePath("/candefense", "/candef/")).toBe("/candefense");
    expect(routePath("/leads", "/")).toBe("/leads");
  });
});
