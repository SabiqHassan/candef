/** Bugs found by walking through the site (2026-12-24), each as the visitor met it. */
import { expect, test, type Page } from "@playwright/test";
import { escape, openExplorer, snapshot } from "./helpers";

const details = (page: Page) => page.getByRole("complementary", { name: "Selection details" });
const rows = (page: Page) => page.locator("li[aria-posinset] button");

test("a double click on a company is one step for the back button", async ({ page }) => {
  await openExplorer(page, "?mode=2d");
  await rows(page).nth(3).dblclick();
  await expect(details(page)).toBeVisible();
  await page.goBack();
  await expect(details(page)).toBeHidden();
});

test("text typed just before a click is neither lost nor brought back", async ({ page }) => {
  await page.clock.install();
  const box = page.getByRole("searchbox");
  await openExplorer(page, "?mode=2d");
  await page.clock.pauseAt(Date.now() + 60_000);
  await box.fill("nor");
  await page.getByRole("button", { name: "Show as list" }).click();
  await page.clock.runFor(1000);
  await expect(page).toHaveURL(/q=nor/);
  await expect(box).toHaveValue("nor");

  await box.fill("north");
  await page.getByRole("button", { name: "Clear filters" }).click();
  await page.clock.runFor(1000);
  await expect(page).not.toHaveURL(/q=/);
  await expect(box).toHaveValue("");
});

test("quick clicks on Zoom in add up in 3D", async ({ page }) => {
  await openExplorer(page, "?mode=3d&dir=0");
  await expect(page.locator("canvas")).toBeVisible();
  await page.waitForTimeout(800);
  // Five steps of 1.3 reach the band where single investments are drawn; one or two do not.
  await page.getByRole("button", { name: "Zoom in" }).click({ clickCount: 5 });
  await expect(page.getByText("Zoomed in: individual investments shown.")).toBeVisible();
});

test("Focus selection is offered only when the map shows the selection", async ({ page }) => {
  await openExplorer(page);
  const { capital } = (await snapshot(page)).graph.lenses;
  const focus = page.getByRole("button", { name: "Focus selection" });
  await openExplorer(page, `?mode=2d&sel=${capital.institutionIds[0]}`);
  await expect(focus).toBeVisible();
  await page.getByRole("tab", { name: "Government" }).click();
  await expect(details(page)).toBeVisible();
  await expect(focus).toBeHidden();
});

test("a link to a section of a dossier opens at that section", async ({ page }) => {
  await openExplorer(page);
  const { slug } = (await snapshot(page)).organizations.find((o) => o.scope === "universe")!;
  await page.goto("/methodology");
  await page.goto(`/company/${slug}#sources`);
  await expect(page.locator("#sources")).toBeInViewport();
});

test("a citation card is not cut off by the table or the phone's panel", async ({ page }) => {
  const card = page.locator("[data-citation-card]");
  /** What sticks out of the scrolling part around the card, and text that sticks out of the card. */
  const cutOff = () =>
    card.evaluate((el) => {
      let box = el.parentElement!;
      while (!/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement!;
      const [a, b] = [el.getBoundingClientRect(), box.getBoundingClientRect()];
      return a.right > b.right || a.left < b.left || a.top < b.top || el.scrollWidth > a.width;
    });
  await openExplorer(page, "?view=list");
  await page.locator("td[data-label='Disclosed capital'] [data-source-chip]").nth(1).click();
  expect(await cutOff()).toBe(false);

  const org = (await snapshot(page)).organizations.find((o) => o.scope === "universe")!;
  await page.setViewportSize({ width: 390, height: 844 });
  await openExplorer(page, `?mode=2d&sel=${org.id}`);
  for (const chip of await details(page).locator("[data-source-chip]").all()) {
    await chip.click();
    expect(await cutOff()).toBe(false);
    await page.keyboard.press("Escape");
  }
});

test("on a small laptop the view buttons stay clear of both open panels", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await openExplorer(page);
  const org = (await snapshot(page)).organizations.find((o) => o.scope === "universe")!;
  await openExplorer(page, `?mode=2d&sel=${org.id}`);
  await page.getByRole("button", { name: "Hide company directory" }).click();
  await page.getByRole("button", { name: "Show company directory" }).click();
  await page.getByRole("button", { name: "Show as list" }).click();
  await expect(page.getByRole("table")).toBeVisible();
});

test("on a phone the whole year slider and every view button are on the screen", async ({
  page,
}) => {
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 700 });
    await openExplorer(page, "?lens=contracts&asof=2021&tmode=active");
    for (const control of await page.locator("[role=toolbar] button, [type=range]").all())
      await expect(control).toBeInViewport({ ratio: 1 });
  }
});

test("a long search text wraps in its chip, so it can be removed", async ({ page }) => {
  await openExplorer(page, `?mode=2d&q=${"longword".repeat(30)}`);
  const chip = page.getByRole("button", { name: /^Remove filter: Search/ });
  await expect(chip).toBeInViewport({ ratio: 1 });
  await chip.click();
  await expect(page).not.toHaveURL(/q=/);
  await expect(page.locator("canvas")).toHaveAttribute("aria-label", /: [1-9]\d* companies/);
});

/** Where the 2D map shows (or is about to show) the selection, from the map's corner. */
const selectionAt = (page: Page) =>
  page.evaluate(() => {
    const map = window.__candef2d as unknown as {
      selected: number;
      goal: unknown;
      at(i: number): [number, number];
      toScreen(x: number, y: number, camera: unknown): [number, number];
    };
    return map.toScreen(...map.at(map.selected), map.goal);
  });

test.describe("on a phone, details never hide what is selected", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  const uncovered = async (page: Page) => {
    const map = (await page.locator("canvas").boundingBox())!;
    const card = (await details(page).boundingBox())!;
    const [x, y] = await selectionAt(page);
    expect(x).toBeGreaterThan(0);
    expect(x).toBeLessThan(map.width);
    expect(y).toBeGreaterThan(0);
    expect(map.y + y).toBeLessThan(card.y - 8);
  };
  const pick = async (page: Page, name: string, tab?: RegExp) => {
    await page.getByRole("button", { name: /^Show company directory/ }).tap();
    const directory = page.getByRole("complementary", { name: "Company directory" });
    if (tab) await directory.getByRole("tab", { name: tab }).tap();
    // A search for an investor would hide the companies it invested in.
    else await directory.getByRole("searchbox").fill(name);
    // Not the chip "Search: <name>", which would remove the search.
    await directory
      .getByRole("button", { name: new RegExp(`^${escape(name)}`) })
      .first()
      .tap();
    await expect(details(page).getByRole("heading", { level: 2, name })).toBeVisible();
  };

  test("a company picked in the directory, and Frame in view", async ({ page }) => {
    await openExplorer(page, "?mode=2d");
    const all = (await snapshot(page)).organizations.filter((o) => o.scope === "universe");
    for (const org of [all[0]!, all[Math.floor(all.length / 2)]!, all.at(-1)!]) {
      await pick(page, org.name);
      await expect(async () => uncovered(page)).toPass({ timeout: 3000 });
      await page.getByRole("button", { name: "Frame in view" }).tap();
      await expect(async () => uncovered(page)).toPass({ timeout: 3000 });
      await details(page)
        .getByRole("button", { name: /^Close/ })
        .tap();
      await page.getByRole("button", { name: /^Show company directory/ }).tap();
      await page.getByRole("button", { name: "Clear search" }).tap();
      await page.getByRole("button", { name: /^Hide company directory/ }).tap();
    }
  });

  test("an investor picked in the directory, with the companies it invested in", async ({
    page,
  }) => {
    await openExplorer(page, "?mode=2d");
    const snap = await snapshot(page);
    const id = snap.graph.lenses.capital.institutionIds[0]!;
    await pick(page, snap.organizations.find((o) => o.id === id)!.name, /^Investors/);
    const card = (await details(page).boundingBox())!;
    const lowest = () =>
      page.evaluate(() => {
        const map = window.__candef2d as unknown as {
          selected: number;
          related: Set<number>;
          goal: unknown;
          at(i: number): [number, number];
          toScreen(x: number, y: number, camera: unknown): [number, number];
        };
        const top = document.querySelector("canvas")!.getBoundingClientRect().top;
        const all = [map.selected, ...map.related].map(
          (i) => map.toScreen(...map.at(i), map.goal)[1] + top,
        );
        return Math.max(...all);
      });
    await expect.poll(lowest).toBeLessThan(card.y);
  });

  test("opening and closing details does not move a map that shows the selection", async ({
    page,
  }) => {
    await openExplorer(page, "?mode=2d");
    await expect(page.locator("canvas")).toBeVisible();
    const camera = () =>
      page.evaluate(() => {
        const { goal, centre } = window.__candef2d as unknown as { goal: object; centre: number[] };
        return JSON.stringify([goal, centre]);
      });
    // A company in the upper middle of the map, found by where the map says it is.
    const spot = await page.evaluate(() => {
      const map = window.__candef2d as unknown as {
        data: { nodes: { kinds: Uint8Array; labels: string[] } };
        at(i: number): [number, number];
        toScreen(x: number, y: number): [number, number];
      };
      const top = document.querySelector("canvas")!.getBoundingClientRect().top;
      return [...map.data.nodes.kinds]
        .flatMap((kind, i) => (kind === 0 ? [{ i, at: map.toScreen(...map.at(i)) }] : []))
        .map(({ i, at: [x, y] }) => ({ name: map.data.nodes.labels[i]!, x, y: y + top }))
        .find(({ x, y }) => x > 40 && x < 220 && y > 190 && y < 350)!;
    });
    const before = await camera();
    // Two quick taps: the second one must not hit whatever a jump put under the finger.
    await page.touchscreen.tap(spot.x, spot.y);
    await expect(details(page)).toBeVisible();
    const chosen = await details(page).getByRole("heading", { level: 2 }).innerText();
    await page.touchscreen.tap(spot.x, spot.y);
    await expect(details(page).getByRole("heading", { level: 2 })).toHaveText(chosen);
    expect(await camera()).toBe(before);
    await details(page)
      .getByRole("button", { name: /^Close/ })
      .tap();
    await expect(details(page)).toBeHidden();
    expect(await camera()).toBe(before);
  });

  test("what was framed beside the details gets the whole map when they close", async ({
    page,
  }) => {
    await openExplorer(page, "?mode=2d");
    const org = (await snapshot(page)).organizations.filter((o) => o.scope === "universe")[5]!;
    const { height } = (await page.locator("canvas").boundingBox())!;
    await pick(page, org.name);
    await page.getByRole("button", { name: "Frame in view" }).tap();
    await details(page)
      .getByRole("button", { name: /^Close/ })
      .tap();
    await expect(details(page)).toBeHidden();
    // Zooming in goes towards the company, not away from it.
    for (let i = 0; i < 4; i++) await page.getByRole("button", { name: "Zoom in" }).tap();
    const at = await page.evaluate((name) => {
      const map = window.__candef2d as unknown as {
        data: { nodes: { labels: string[] } };
        goal: unknown;
        at(i: number): [number, number];
        toScreen(x: number, y: number, camera: unknown): [number, number];
      };
      return map.toScreen(...map.at(map.data.nodes.labels.indexOf(name)), map.goal);
    }, org.name);
    expect(at[0]).toBeGreaterThan(0);
    expect(Math.abs(at[1] - height / 2)).toBeLessThan(80);

    // The overview of another view, opened while a card covers most of the map.
    await openExplorer(page, "?mode=2d&lens=contracts");
    await pick(page, org.name);
    await page.getByRole("button", { name: "Frame in view" }).tap();
    await details(page)
      .getByRole("button", { name: /^Close/ })
      .tap();
    await page.getByRole("button", { name: "Reset view" }).tap();
    await pick(page, org.name);
    await page.getByRole("tab", { name: "Capital" }).tap();
    await expect(page).not.toHaveURL(/lens=/);
    await page.waitForTimeout(300);
    await details(page)
      .getByRole("button", { name: /^Close/ })
      .tap();
    await expect(details(page)).toBeHidden();
    const camera = () =>
      page.evaluate(() => {
        const { goal } = window.__candef2d as unknown as { goal: Record<string, number> };
        return Object.values(goal).map((n) => Math.round(n * 100));
      });
    const closed = await camera();
    // A search is still on, so the same filter applies to both.
    await page.getByRole("button", { name: "Reset view" }).tap();
    await expect.poll(camera).toEqual(closed);
  });

  test("a tap on the empty map gives it all its room back, and so does turning a tablet", async ({
    page,
  }) => {
    await openExplorer(page, "?mode=2d");
    const snap = await snapshot(page);
    const id = snap.graph.lenses.capital.institutionIds[0]!;
    const { name } = snap.organizations.find((o) => o.id === id)!;
    const scale = () =>
      page.evaluate(() => (window.__candef2d as unknown as { goal: { scale: number } }).goal.scale);
    const overview = await scale();
    await pick(page, name, /^Investors/);
    await page.waitForTimeout(600);
    const beside = await scale();
    // Right under the view tabs, clear of the framed network.
    await page.touchscreen.tap(378, 70);
    await expect(details(page)).toBeHidden();
    await expect.poll(scale).toBeGreaterThan(beside * 1.2);

    await page.setViewportSize({ width: 768, height: 1024 });
    await pick(page, name, /^Investors/);
    await page.waitForTimeout(600);
    await page.setViewportSize({ width: 1024, height: 768 });
    await expect(page.getByRole("button", { name: "Hide company directory" })).toBeVisible();
    await page.waitForTimeout(600);
    // The map between the two side panels is narrow, not a dot.
    expect(await scale()).toBeGreaterThan(overview * 0.3);
  });

  test("a link to a company in 3D opens with the whole network around it", async ({ page }) => {
    await openExplorer(page, "?mode=3d");
    const org = (await snapshot(page)).organizations.find((o) => o.scope === "universe")!;
    await page.goto(`/?mode=3d&sel=${org.id}`);
    await expect(details(page)).toBeVisible();
    // Names of sectors are drawn around it; close up, the company stood alone.
    await expect
      .poll(() => page.locator(".explorer-label:visible").count(), { timeout: 5000 })
      .toBeGreaterThan(3);
  });

  test("a citation card can always be closed", async ({ page }) => {
    await openExplorer(page);
    const { edges } = (await snapshot(page)).graph.lenses.contracts;
    for (const { id } of [edges[0]!, edges[40]!]) {
      await openExplorer(page, `?mode=2d&lens=contracts&rel=${encodeURIComponent(id)}`);
      for (const chip of (await details(page).locator("[data-source-chip]").all()).slice(0, 4)) {
        await chip.tap();
        await page.getByRole("button", { name: "Close citation" }).tap();
        await expect(page.locator("[data-citation-card]")).toHaveCount(0);
      }
    }
  });

  test("a company picked while the 3D view is open", async ({ page }) => {
    await openExplorer(page, "?mode=3d");
    const all = (await snapshot(page)).organizations.filter((o) => o.scope === "universe");
    for (const org of [all[3]!, all.at(-3)!]) {
      await page.goto(`/?mode=3d`);
      await expect(page.locator("canvas")).toBeVisible();
      await pick(page, org.name);
      // Its name is drawn beside it; a name behind the card or off the map is not drawn.
      const name = page.locator(".explorer-label:visible", { hasText: org.name });
      const card = (await details(page).boundingBox())!;
      await expect(name).toBeVisible();
      expect((await name.boundingBox())!.y).toBeLessThan(card.y);
    }
  });
});

test("the header of the list stays above the rows that scroll under it", async ({ page }) => {
  await openExplorer(page, "?view=list");
  const table = page.getByRole("table");
  await expect(table).toBeVisible();
  const covered = await table.evaluate(async (el) => {
    let scroller = el.parentElement!;
    while (!/auto|scroll/.test(getComputedStyle(scroller).overflowY))
      scroller = scroller.parentElement!;
    let count = 0;
    for (let top = 100; top < 800; top += 7) {
      scroller.scrollTop = top;
      for (const button of el.querySelectorAll("thead button")) {
        const { left, top, width, height } = button.getBoundingClientRect();
        const hit = document.elementFromPoint(left + width / 2, top + height / 2);
        if (!button.contains(hit)) count++;
      }
    }
    return count;
  });
  expect(covered).toBe(0);
});

test("the gap between a source button and its card belongs to the card", async ({ page }) => {
  await openExplorer(page, "?view=list&dir=0");
  const chips = page.locator("tbody [data-source-chip]");
  for (const i of [0, 3, 6, 9]) {
    await chips.nth(i).hover();
    const card = page.locator("[data-citation-card]");
    await expect(card).toHaveCount(1);
    const title = await card.innerText();
    const from = (await chips.nth(i).boundingBox())!;
    const to = (await card.boundingBox())!;
    const down = to.y > from.y;
    // Slowly, pixel by pixel, straight into the card.
    const x = from.x + from.width / 2;
    const start = down ? from.y + from.height - 1 : from.y + 1;
    for (let step = 0; step <= 12; step++) await page.mouse.move(x, start + (down ? step : -step));
    await expect(card).toHaveCount(1);
    expect(await card.innerText()).toBe(title);
    await page.mouse.move(5, 5);
    await expect(card).toHaveCount(0);
  }
});

test("a long citation card is in view wherever its button is, and scrolls inside", async ({
  page,
}) => {
  await openExplorer(page);
  const { slug } = (await snapshot(page)).organizations.find((o) => o.scope === "universe")!;
  await page.goto(`/company/${slug}`);
  const card = page.locator("[data-citation-card]");
  for (const [width, height] of [
    [1366, 420],
    [390, 500],
  ] as const) {
    await page.setViewportSize({ width, height });
    const chips = page.locator("[data-source-chip]");
    for (const i of [0, 3, 6]) {
      for (const block of ["start", "center", "end"] as const) {
        await chips.nth(i).evaluate((el, block) => el.scrollIntoView({ block }), block);
        await chips.nth(i).evaluate((el) => (el as HTMLElement).click());
        await expect(card).toHaveCount(1);
        const { top, bottom, total } = await card.evaluate((el) => {
          const { top, bottom, height } = el.getBoundingClientRect();
          return { top, bottom, total: height };
        });
        const visible = Math.min(bottom, height) - Math.max(top, 0);
        // At least a readable part, and never cut off at the top.
        expect(top).toBeGreaterThanOrEqual(0);
        expect(visible).toBeGreaterThan(Math.min(total, 100) - 1);
        await page.getByRole("button", { name: "Close citation" }).click();
        await expect(card).toHaveCount(0);
      }
    }
  }
});

test("a card opened by keyboard takes the side with room for all of it", async ({ page }) => {
  await openExplorer(page);
  const { slug } = (await snapshot(page)).organizations.find((o) => o.scope === "universe")!;
  await page.goto(`/company/${slug}`);
  const chip = page
    .locator("#sources")
    .locator("xpath=preceding::button[@data-source-chip]")
    .last();
  await expect(chip).toBeVisible();
  // Near the bottom of the window: there is room above, not below.
  await chip.evaluate((el) => {
    el.scrollIntoView({ block: "end" });
    (el as HTMLElement).focus({ preventScroll: true });
  });
  await page.keyboard.press("Enter");
  const card = page.locator("[data-citation-card]");
  await expect(card).toHaveAttribute("data-placement", "above");
  const body = card.locator("> :last-child");
  expect(await body.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
  // A card without anything to scroll lets the page scroll.
  const box = (await card.boundingBox())!;
  await page.mouse.move(box.x + 40, box.y + 60);
  await page.mouse.wheel(0, -40);
  await page.waitForTimeout(100);
  await page.mouse.wheel(0, -40);
  await expect
    .poll(async () => (await chip.boundingBox())!.y)
    .toBeGreaterThan(box.y + box.height + 50);
});

test("a click anywhere on a source button opens that source, not its neighbour's", async ({
  page,
}) => {
  await openExplorer(page);
  const snap = await snapshot(page);
  const several = snap.rounds.find((r) => r.disclosures.length > 1)!;
  const { slug } = snap.organizations.find((o) => o.id === several.companyId)!;
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`/company/${slug}`);
    const chips = page.locator("[data-source-chip]");
    await expect(chips.first()).toBeVisible();
    const stolen = await chips.evaluateAll((all) =>
      all.flatMap((chip) => {
        chip.scrollIntoView({ block: "center" });
        const { left, top, width, height } = chip.getBoundingClientRect();
        return [0.1, 0.5, 0.9]
          .flatMap((x) => [0.1, 0.5, 0.9].map((y) => [left + width * x, top + height * y] as const))
          .filter(([x, y]) => document.elementFromPoint(x, y) !== chip)
          .map(() => chip.getAttribute("aria-label"));
      }),
    );
    expect(stolen).toEqual([]);
    expect(await chips.count()).toBeGreaterThan(4);
  }
});

test("the source list of a dossier reads as sentences on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openExplorer(page);
  const { slug } = (await snapshot(page)).organizations.find((o) => o.scope === "universe")!;
  await page.goto(`/company/${slug}#sources`);
  const word = page.locator("#sources li li").first().getByText("Supports", { exact: true });
  // Squeezed into a column of its own, the word broke into four lines.
  expect(await word.evaluate((el) => el.getClientRects().length)).toBe(1);
  expect((await word.boundingBox())!.height).toBeLessThan(24);
});

test("every line under the pointer is listed, however many meet there", async ({ page }) => {
  await openExplorer(page);
  const { edges } = (await snapshot(page)).graph.lenses.capital;
  const ids = edges.slice(0, 30).map((e) => e.id);
  await openExplorer(page, `?mode=2d&rel=${ids.map(encodeURIComponent).join()},${ids[0]}`);
  await expect(details(page).getByRole("heading", { level: 2 })).toHaveText(
    "30 overlapping relationships",
  );
});

test("a small map draws a line to each company from the start", async ({ page }) => {
  await openExplorer(page);
  const snap = await snapshot(page);
  const { capital } = snap.graph.lenses;
  capital.edges = capital.edges.slice(0, 40);
  await page.route("**/snapshot*.json", (route) => route.fulfill({ json: snap }));
  for (const mode of ["2d", "3d"]) {
    await openExplorer(page, `?mode=${mode}`);
    await expect(page.locator("canvas")).toHaveAttribute("aria-label", /\b40 relationships drawn/);
    await expect(
      page.getByText("Each line joins an investor and a company it invested in."),
    ).toBeVisible();
  }
});
