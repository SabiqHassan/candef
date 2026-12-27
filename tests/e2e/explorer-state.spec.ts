/** Two small explorer behaviours that an earlier clean-up changed by accident. */
import { expect, test } from "@playwright/test";
import { openExplorer, snapshot } from "./helpers";

test("an unknown market filter in the address shows no chip, but can be cleared", async ({
  page,
}) => {
  await openExplorer(page, "?mode=2d&view=graph&market=bogus");
  await expect(page.getByRole("button", { name: "Clear filters" }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /^Remove filter/ })).toHaveCount(0);
});

test("an open co-investor comparison is still open after a look at another lens", async ({
  page,
}) => {
  await openExplorer(page);
  const { graph } = await snapshot(page);
  // Two investors linked to one company are co-investors.
  const lines = graph.lenses.capital.edges.filter((e) => e.kind === "capital");
  const shared = lines.find((a) => lines.some((b) => b !== a && b.target === a.target))!;
  await openExplorer(page, `?mode=2d&view=graph&sel=${shared.source}`);
  const panel = page.getByRole("complementary", { name: "Selection details" });
  await panel.locator("[aria-pressed=false]").first().click();
  await expect(panel.getByText(/^Shared with /)).toBeVisible();
  await page.getByRole("tab", { name: "Government" }).click();
  await expect(panel.getByText(/^Shared with /)).toHaveCount(0);
  await page.getByRole("tab", { name: "Capital" }).click();
  await expect(panel.getByText(/^Shared with /)).toBeVisible();
});
