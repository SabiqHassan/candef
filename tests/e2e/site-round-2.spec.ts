/**
 * Fixes from the December 2026 site review: scroll positions, focus, citation cards on phones,
 * search dead ends and printing.
 */
import { expect, test } from "@playwright/test";
import { escape, openExplorer, snapshot } from "./helpers";

const directory = "Company directory";

test("choosing a company keeps the directory where it was, and moves focus to the details", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 420 });
  await openExplorer(page);
  const list = page.getByRole("complementary", { name: directory }).locator("ul").last();
  await list.evaluate((el) => el.scrollTo(0, 200));
  const before = await list.evaluate((el) => el.scrollTop);
  expect(before).toBeGreaterThan(0);
  const row = list.getByRole("button").nth(6);
  await row.evaluate((el: HTMLElement) => el.focus({ preventScroll: true }));
  await row.evaluate((el: HTMLElement) => el.click());
  const panel = page.getByRole("complementary", { name: "Selection details" });
  await expect(panel).toBeFocused();
  expect(await list.evaluate((el) => el.scrollTop)).toBe(before);
  await panel.getByRole("button", { name: "Close company details" }).click();
  await expect(row).toBeFocused();
});

test("a related company opens at the top, and the way back keeps the lens", async ({ page }) => {
  await openExplorer(page);
  const snap = await snapshot(page);
  const universe = snap.organizations.filter((o) => o.scope === "universe");
  const first = universe.find((o) =>
    universe.some((x) => x.id !== o.id && x.segment.value?.id === o.segment.value?.id),
  )!;
  await page.goto(`/?lens=industry&sel=${first.id}`);
  await page.getByRole("link", { name: "Open dossier" }).click();
  await expect(page.getByRole("heading", { level: 1, name: first.name })).toBeVisible();
  const related = page.locator('.page a[href^="/company/"]').last();
  await related.scrollIntoViewIfNeeded();
  await related.click();
  await expect(page.getByRole("heading", { level: 1, name: first.name })).toHaveCount(0);
  expect(await page.locator(".page").evaluate((el) => el.scrollTop)).toBe(0);
  await page.getByRole("link", { name: "Back to the explorer" }).click();
  await expect(page).toHaveURL(/lens=industry/);
  await expect(page.getByRole("complementary", { name: "Selection details" })).toBeVisible();
});

test("citation cards stay on a phone screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await openExplorer(page);
  const snap = await snapshot(page);
  const org = snap.organizations.find((o) => o.scope === "universe")!;
  await page.goto(`/company/${org.slug}`);
  await expect(page.getByRole("heading", { level: 1, name: org.name })).toBeVisible();
  const chips = page.locator("[data-source-chip]");
  const n = Math.min(12, await chips.count());
  expect(n).toBeGreaterThan(0);
  for (let i = 0; i < n; i++) {
    await chips.nth(i).click();
    const box = (await page.locator("[data-citation-card]").boundingBox())!;
    expect(box.x, `card ${i}`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, `card ${i}`).toBeLessThanOrEqual(390);
    await page.keyboard.press("Escape");
  }
});

test("searching for an investor points to the match", async ({ page }) => {
  await openExplorer(page);
  const snap = await snapshot(page);
  const id = snap.graph.lenses.capital.institutionIds.find((i) => {
    const name = snap.organizations.find((o) => o.id === i)!.name;
    return !snap.organizations.some((o) => o.scope === "universe" && o.name.includes(name));
  })!;
  const name = snap.organizations.find((o) => o.id === id)!.name;
  await page.getByRole("searchbox", { name: "Search companies and institutions" }).fill(name);
  await page.getByRole("button", { name: /^Show \d+ matching investors?$/ }).click();
  await expect(
    page
      .getByRole("complementary", { name: directory })
      .getByRole("listitem")
      .getByRole("button", { name: new RegExp(`^${escape(name)}`) }),
  ).toBeVisible();
});

test("a government body lists its companies", async ({ page }) => {
  await openExplorer(page);
  const snap = await snapshot(page);
  const a = snap.agreements.find((g) => g.counterpartyId && g.attributions.length)!;
  const company = snap.organizations.find((o) => o.id === a.attributions[0]!.orgId)!;
  await page.goto(`/?lens=contracts&sel=${a.counterpartyId}`);
  const panel = page.getByRole("complementary", { name: "Selection details" });
  await expect(panel.getByRole("heading", { level: 4, name: "Companies" })).toBeVisible();
  const all = panel.getByRole("button", { name: /^Show all \d+$/ });
  if (await all.count()) await all.click();
  await panel.getByRole("button", { name: company.name, exact: true }).click();
  await expect(page.getByRole("heading", { level: 2, name: company.name })).toBeVisible();
});

test("the map buttons all fit on a small phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await openExplorer(page);
  for (const b of await page.getByRole("toolbar").getByRole("button").all()) {
    const box = (await b.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
  }
});

test("a dossier prints in full, dark on white", async ({ page }) => {
  await openExplorer(page);
  const snap = await snapshot(page);
  const org = snap.organizations.find((o) => o.scope === "universe")!;
  await page.goto(`/company/${org.slug}`);
  await expect(page.getByRole("heading", { level: 1, name: org.name })).toBeVisible();
  await page.emulateMedia({ media: "print" });
  const m = await page.locator(".page").evaluate((el) => ({
    clipped: el.scrollHeight > el.clientHeight + 1,
    color: getComputedStyle(el.querySelector("h1")!).color,
  }));
  expect(m.clipped).toBe(false);
  expect(m.color).toBe("rgb(17, 17, 17)");
});
