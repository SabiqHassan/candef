/**
 * The lead search page (P-59, option B) against the fictional demo leads: it is clearly labelled as
 * unverified, searching and filtering work, a lead shows its government records, the URL carries
 * the search, and the page is usable by keyboard, on a phone and with no accessibility violations.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page, type Route } from "@playwright/test";
import { demoLeadsFile } from "../../pipeline/ingest/gov/ask/siteDemo";
import { siteFiles } from "../../pipeline/ingest/gov/ask/siteExport";

const open = async (page: Page, q = "") => {
  await page.goto(`/leads${q}`);
  await expect(
    page.getByRole("heading", { level: 1, name: "Leads from government data" }),
  ).toBeVisible();
  await expect(page.getByRole("searchbox", { name: "Search leads" })).toBeVisible();
};

test("is reachable from the navigation and says what it is", async ({ page }) => {
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "Leads", exact: true })
    .click();
  await expect(page).toHaveTitle("Leads from government data | CANDEF");
  const note = page
    .getByRole("note")
    .filter({ hasText: "Unverified leads from public government data" });
  await expect(note).toContainText("not CANDEF companies");
  await expect(note).toContainText("Fictional demonstration leads");
});

test("search finds synonyms and the count updates", async ({ page }) => {
  await open(page);
  const all = await page.locator("#results-h").innerText();
  await page.getByRole("searchbox", { name: "Search leads" }).fill("drone");
  await expect(page.getByRole("button", { name: /Tidewater UAS Labs/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Alder Ridge Robotics/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Prairie Airframes/ })).toHaveCount(0);
  expect(await page.locator("#results-h").innerText()).not.toBe(all);
  await expect(page).toHaveURL(/q=drone/);
  await page.getByRole("searchbox", { name: "Search leads" }).fill("xylophone");
  await expect(page.getByText("No lead matches.")).toBeVisible();
});

test("filters narrow the list and can be cleared", async ({ page }) => {
  await open(page);
  // The filters fit their column: nothing in the rail is cut off or scrolls sideways.
  const rail = page.getByRole("search", { name: "Search leads" });
  expect(await rail.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
  await page.getByLabel("Province").selectOption("QC");
  await expect(page.getByRole("button", { name: /Orbit Line Space Systems/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Alder Ridge/ })).toHaveCount(0);
  await page.getByLabel("Province").selectOption("");
  await page.getByLabel("Space", { exact: true }).click();
  await expect(page.getByLabel("Space", { exact: true })).toBeChecked();
  await expect(page.getByRole("button", { name: /Orbit Line/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Northwind Optics/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Clear search and filters" }).click();
  await expect(page.getByRole("button", { name: /Northwind Optics/ })).toBeVisible();
});

test("a lead shows its government records, why it is a lead, and what is unknown", async ({
  page,
}) => {
  await open(page);
  await page.getByRole("button", { name: /Harbour Light Sonar/ }).click();
  const detail = page.getByRole("region", { name: "Lead: Harbour Light Sonar Inc. (fictional)" });
  await expect(detail).toBeFocused();
  await expect(detail).toContainText("Unverified lead. Not researched by CANDEF.");
  await expect(detail).toContainText("Regional Defence Investment Initiative");
  await expect(detail).toContainText("Funded through a defence programme");
  await expect(detail).toContainText("Founding year: not in government data.");
  // Demo records are invented: never linked to the real open-data portal.
  await expect(detail.getByRole("link", { name: /View the government record/ })).toHaveCount(0);
  await expect(page).toHaveURL(/sel=demo%3Aharbour-sonar/);
  await detail.getByRole("button", { name: "Copy research request" }).click();
});

test("the selection and search survive a reload and the back button", async ({ page }) => {
  await open(page, "?q=satellite");
  await page.getByRole("button", { name: /Orbit Line/ }).click();
  await page.reload();
  await expect(page.getByRole("region", { name: /Lead: Orbit Line/ })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("region", { name: "Lead details" })).toBeVisible();
});

test("works on a phone: filters sit behind a button and a lead replaces the list", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await open(page);
  const toggle = page.getByRole("button", { name: /^Filters/ });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByLabel("Province")).toBeHidden();
  await toggle.click();
  await expect(page.getByLabel("Province")).toBeVisible();
  await page.getByRole("button", { name: /Tidewater UAS Labs/ }).click();
  await expect(page.getByRole("region", { name: /Lead: Tidewater/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: /^\d+ leads?/ })).toBeHidden();
  await page.getByRole("button", { name: "Back to results" }).click();
  await expect(page.getByRole("button", { name: /Tidewater UAS Labs/ })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
  expect(overflow).toBe(false);
});

test("the note that a request was copied belongs to one lead", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page);
  await page.getByRole("button", { name: /Harbour Light Sonar/ }).click();
  await page.getByRole("button", { name: "Copy research request" }).click();
  await expect(page.getByText(/^Copied\./)).toBeVisible();
  await page.getByRole("button", { name: /Orbit Line/ }).click();
  await expect(page.getByRole("region", { name: /Lead: Orbit Line/ })).toBeVisible();
  await expect(page.getByText(/^Copied\./)).toHaveCount(0);
});

test("a link to a lead that no longer exists says so", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await open(page, "?sel=demo%3Agone");
  const note = page.getByText("The lead in this link is not in the current data.");
  await expect(note).toBeInViewport();
  await page.getByRole("button", { name: /Orbit Line/ }).click();
  await expect(note).toHaveCount(0);
});

test("a search text without a word to look for says that it is left out", async ({ page }) => {
  await open(page);
  const all = await page.locator("#results-h").innerText();
  const note = page.getByText("has no word to search for");
  for (const text of ["the", "c++", "🚀"]) {
    await page.getByRole("searchbox", { name: "Search leads" }).fill(text);
    await expect(note).toContainText(`“${text}”`);
    await expect(page.locator("#results-h")).toHaveText(all);
  }
  for (const text of ["the drone", " ", ""]) {
    await page.getByRole("searchbox", { name: "Search leads" }).fill(text);
    await expect(note).toHaveCount(0);
  }
});

test("ordinary typing does not flash the note about words that are left out", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const seen = ((window as unknown as { seen: string[] }).seen = []) as string[];
    new MutationObserver(() => {
      const note = [...document.querySelectorAll("p")].find((p) =>
        p.textContent.includes("no word to search for"),
      );
      if (note) seen.push(note.textContent);
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page
    .getByRole("searchbox", { name: "Search leads" })
    .pressSequentially("a drone", { delay: 120 });
  await expect(page.getByRole("button", { name: /Tidewater UAS Labs/ })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([]);
});

test("stepping through a filter by keyboard keeps the focus when it closes a lead", async ({
  page,
}) => {
  await open(page);
  await page.getByRole("button", { name: /Orbit Line/ }).click();
  await expect(page.getByRole("region", { name: /Lead: Orbit Line/ })).toBeVisible();
  const province = page.getByLabel("Province");
  await province.focus();
  await province.selectOption("QC");
  await expect(page.getByRole("region", { name: "Lead details" })).toBeVisible();
  await expect(province).toBeFocused();
});

test("clearing the filters with a lead open stays at the filters", async ({ page }) => {
  await open(page, "?prov=QC");
  await page.getByRole("button", { name: /Orbit Line/ }).click();
  await expect(page.getByRole("region", { name: /Lead: Orbit Line/ })).toBeVisible();
  await page.getByRole("button", { name: "Clear search and filters" }).click();
  await expect(page.getByRole("region", { name: "Lead details" })).toBeVisible();
  await expect(page.locator("button[data-lead]:focus")).toHaveCount(0);
});

test("beside the list, another lead opens at its first line too", async ({ page }) => {
  await page.setViewportSize({ width: 1300, height: 420 });
  await open(page);
  await page.getByRole("button", { name: /Harbour Light Sonar/ }).click();
  const detail = page.getByRole("region", { name: /^Lead: / });
  await detail.evaluate((el) => (el.scrollTop = 300));
  expect(await detail.evaluate((el) => el.scrollTop)).toBeGreaterThan(50);
  await page.locator("button[data-lead]").last().dispatchEvent("click");
  await expect(detail).not.toHaveAccessibleName(/Harbour/);
  expect(await detail.evaluate((el) => el.scrollTop)).toBe(0);
});

test("the box for a key keeps a usable width on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await open(page);
  // This build has no key box (only the public edition does): the same row, filled the same way.
  const width = await page.locator("#ask-q").evaluate((question) => {
    const row = question.parentElement!.cloneNode() as HTMLElement;
    row.innerHTML =
      '<input type="password"><select><option>Sonnet 5.5 (better with vague requests)</option></select>';
    question.closest("section")!.append(row);
    return row.querySelector("input")!.getBoundingClientRect().width;
  });
  expect(width).toBeGreaterThan(180);
});

test("has no accessibility violations (list, detail, phone)", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: /Alder Ridge/ }).click();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.setViewportSize({ width: 390, height: 800 });
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test.describe("while the leads arrive in two files", () => {
  /** 280 fictional leads: the first screen holds 100, the second file the others. */
  const demo = demoLeadsFile();
  const leads = Array.from({ length: 40 }, (_, i) =>
    demo.leads.map((lead) => ({ ...lead, key: `${lead.key}-${i}` })),
  ).flat();
  const [rest, start] = siteFiles({ ...demo, leads, meta: { ...demo.meta, count: 280 } }) as [
    [string, string],
    [string, string],
  ];
  const onFirstScreen = JSON.parse(start[1]).leads[0].key as string[];
  const later = leads.find((lead) => !onFirstScreen.includes(lead.key))!;
  const send = (body: string) => (route: Route) =>
    route.fulfill({ contentType: "application/json", body });
  const serve = async (page: Page, answer: (route: Route) => unknown) => {
    await page.route("**/data/demo/leads.json", send(start[1]));
    await page.route(`**/data/demo/${rest[0]}`, answer);
  };
  const rows = (page: Page) => page.locator("button[data-lead]");
  const count = (page: Page) => page.locator("#results-h");
  const search = (page: Page) => page.getByRole("searchbox", { name: "Search leads" });

  test("the first screen opens at once; a search waits for every lead", async ({ page }) => {
    let arrive = () => {};
    const arrived = new Promise<void>((done) => (arrive = done));
    await serve(page, (route) => arrived.then(() => send(rest[1])(route)));
    await open(page);
    await expect(count(page)).toHaveText("280 leads, best 100 shown");
    await expect(rows(page)).toHaveCount(100);
    await search(page).fill("sonar");
    await expect(count(page)).toHaveText("Loading all 280 leads to search them…");
    await expect(rows(page)).toHaveCount(0);
    await expect(page.getByText("No lead matches.")).toHaveCount(0);
    arrive();
    await expect(count(page)).toHaveText("40 leads");
    await expect(rows(page)).toHaveCount(40);
    await search(page).fill("");
    await expect(count(page)).toHaveText("280 leads, best 100 shown");
    expect(
      await rows(page).evaluateAll((all) => all.map((row) => row.getAttribute("data-lead"))),
    ).toEqual(onFirstScreen);
  });

  test("on a phone a lead opens at its first line, wherever it was in the list", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await serve(page, send(rest[1]));
    await open(page);
    await expect(count(page)).toHaveText("280 leads, best 100 shown");
    const back = page.getByRole("button", { name: "Back to results" });
    for (const row of [0, 12, 60, 99]) {
      await rows(page).nth(row).click();
      await expect(back).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole("region", { name: /^Lead: / })).toBeFocused();
      await expect(page.locator("article h2")).toBeInViewport({ ratio: 1 });
      await back.click();
      await expect(rows(page).nth(row)).toBeInViewport({ ratio: 1 });
    }
    await page.goto(`/leads?sel=${encodeURIComponent(onFirstScreen[50]!)}`);
    await expect(back).toBeInViewport({ ratio: 1 });
  });

  test("a shared lead that is not on the first screen opens when it arrives", async ({ page }) => {
    let arrive = () => {};
    const arrived = new Promise<void>((done) => (arrive = done));
    await page.setViewportSize({ width: 390, height: 800 });
    await serve(page, (route) => arrived.then(() => send(rest[1])(route)));
    await open(page, `?sel=${encodeURIComponent(later.key)}`);
    await expect(page.getByText("Loading this lead…")).toBeVisible();
    arrive();
    await expect(page.getByRole("region", { name: `Lead: ${later.name}` })).toBeVisible();
    await expect(page.locator("article h2")).toBeInViewport({ ratio: 1 });
    await page.getByRole("button", { name: "Back to results" }).click();
    await expect(rows(page)).toHaveCount(100);
  });

  test("a shared lead that arrives late does not move the page away from typing", async ({
    page,
  }) => {
    let arrive = () => {};
    const arrived = new Promise<void>((done) => (arrive = done));
    await page.setViewportSize({ width: 390, height: 800 });
    await serve(page, (route) => arrived.then(() => send(rest[1])(route)));
    await open(page, `?sel=${encodeURIComponent(later.key)}`);
    const question = page.locator("#ask-q");
    await question.fill("Which companies");
    arrive();
    await expect(page.getByRole("region", { name: `Lead: ${later.name}` })).toBeAttached();
    await expect(question).toBeInViewport({ ratio: 1 });
  });

  test("a shared lead that could not be loaded is mentioned", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await serve(page, (route) => route.abort());
    await open(page, `?sel=${encodeURIComponent(later.key)}`);
    const alert = page.getByRole("alert");
    await expect(alert).toContainText("the lead in this link cannot be shown");
    await open(page);
    await expect(alert).toContainText("have loaded, so search and filters do not work yet");
  });

  test("a second file that fails is explained and can be tried again", async ({ page }) => {
    let answer: (route: Route) => unknown = (route) => route.abort();
    await serve(page, (route) => answer(route));
    await open(page);
    const alert = page.getByRole("alert");
    await expect(alert).toContainText("Only the first 100 of 280 leads have loaded");
    await expect(alert).toContainText("could not be reached");
    await expect(rows(page)).toHaveCount(100);
    await search(page).fill("sonar");
    await expect(count(page)).toHaveText("Not searched yet");
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    // A new release has replaced the file this page asks for.
    answer = (route) => route.fulfill({ status: 404 });
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(alert).toContainText("updated while this page was open");
    answer = send(rest[1]);
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(count(page)).toHaveText("40 leads");
    await expect(alert).toHaveCount(0);
  });

  test("a failed second attempt keeps the leads that are on the screen", async ({ page }) => {
    await serve(page, (route) => route.abort());
    await open(page);
    await expect(page.getByRole("alert")).toBeVisible();
    await page.route("**/data/demo/leads.json", (route) => route.fulfill({ status: 503 }));
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByRole("alert")).toContainText("HTTP 503");
    await expect(rows(page)).toHaveCount(100);
  });

  test("a file of the earlier format is refused in plain words", async ({ page }) => {
    await page.route("**/data/demo/leads.json", send(JSON.stringify({ ...demo, version: 1 })));
    await page.goto("/leads");
    await expect(page.getByRole("alert")).toContainText("cannot read the leads data. Reloading");
  });
});
