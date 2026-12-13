import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";

const FIXTURES_DIR = new URL("../../../fixtures/", import.meta.url);
const SCREENSHOT_DIR = process.env.M10_SCREENSHOT_DIR;

async function withoutFilePickers(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
}

async function openFixture(page: Page, filename: string) {
  const raw = readFileSync(new URL(filename, FIXTURES_DIR));
  const chooser = page.waitForEvent("filechooser");
  await page.getByTestId("open-project").click();
  await (await chooser).setFiles({
    name: filename,
    mimeType: "application/json",
    buffer: raw,
  });
}

test.describe("M10: composizione cinematica, alberi oscillanti e alberi a gomiti", () => {
  const fixtures = [
    {
      file: "oscillating_rack_and_chain.automa.json",
      shaftId: "shaft_osc",
      expectedDerived: "oscillante",
    },
    {
      file: "articulated_koi_spine.automa.json",
      shaftId: "shaft_tail_osc",
      expectedDerived: "oscillante",
    },
    {
      file: "crankshaft_wire_walker.automa.json",
      shaftId: "shaft_crank",
      expectedDerived: "2 gomiti",
    },
  ] as const;

  for (const fx of fixtures) {
    test(`apre ${fx.file}, anima la viewport 3D e mostra i valori derivati`, async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      await withoutFilePickers(page);
      await page.goto("/");
      await openFixture(page, fx.file);

      await expect(page.getByTestId("validity")).toHaveAttribute("data-valid", "true");
      const vp = page.getByTestId("viewport-3d");
      await expect(vp).toBeVisible();
      await expect(vp.locator("canvas")).toBeVisible();

      // Scrub timeline a 90°
      const thetaInput = page.getByTestId("theta-input");
      await thetaInput.fill("90");
      await thetaInput.press("Enter");
      await expect(thetaInput).toHaveValue("90");

      // Seleziona l'albero nell'albero del progetto e verifica i valori calcolati M10
      await page.getByRole("button", { name: fx.shaftId }).first().click();
      await expect(page.getByText(fx.expectedDerived).first()).toBeVisible();

      if (SCREENSHOT_DIR) {
        const stem = fx.file.replace(".automa.json", "");
        await page.screenshot({ path: resolve(SCREENSHOT_DIR, `m9_${stem}.png`), fullPage: false });
      }

      expect(errors).toEqual([]);
    });
  }
});
