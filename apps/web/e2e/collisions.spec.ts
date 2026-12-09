import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";

const FIXTURES_DIR = new URL("../../../fixtures/", import.meta.url);

const TEST_STL = `solid test_head
facet normal 0 0 1
  outer loop
    vertex 0 0 10
    vertex 10 0 10
    vertex 10 10 10
  endloop
endfacet
facet normal 0 0 -1
  outer loop
    vertex 0 0 0
    vertex 10 10 0
    vertex 10 0 0
  endloop
endfacet
endsolid test_head
`;

async function withoutFilePickers(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
}

test.describe("M4: volumi, collisioni, report JSON e mesh di riferimento", () => {
  test("fixture negativo segnala la collisione, salta a θ al clic ed esporta automa.report.json", async ({
    page,
  }) => {
    await withoutFilePickers(page);
    await page.goto("/");

    const raw = readFileSync(new URL("invalid/moving_parts_collision.automa.json", FIXTURES_DIR));
    const chooser = page.waitForEvent("filechooser");
    await page.getByTestId("open-project").click();
    await (await chooser).setFiles({
      name: "moving_parts_collision.automa.json",
      mimeType: "application/json",
      buffer: raw,
    });

    await expect(page.getByTestId("validity")).toHaveAttribute("data-valid", "false");
    const partCollisionBtn = page
      .getByTestId("issues")
      .locator('button[data-code="part_collision"]')
      .first();
    await expect(partCollisionBtn).toBeVisible();

    // Clic sulla diagnostica → porta la timeline all'angolo θ critico
    await partCollisionBtn.click();
    const thetaVal = Number((await page.getByTestId("theta-input").inputValue()).replace(",", "."));
    expect(thetaVal).toBeGreaterThan(0);

    // Esportazione automa.report.json
    const downloadPromise = page.waitForEvent("download");
    await page.getByTestId("export-report").click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.report\.json$/);
    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const c of stream) chunks.push(Buffer.from(c));
    const reportJson = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      report_version: number;
      valid: boolean;
      summary: { part_collisions: number };
    };
    expect(reportJson.report_version).toBe(1);
    expect(reportJson.valid).toBe(false);
    expect(reportJson.summary.part_collisions).toBeGreaterThan(0);
  });

  test("importazione e scalatura di una mesh STL di riferimento su una parte", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("open-example").click();
    await expect(page.getByTestId("viewport-3d")).toBeVisible();

    // Seleziona la prima parte (`part_head`)
    await page.getByTestId("tree-parts-0").click();
    await expect(page.getByTestId("mesh-import-panel")).toBeVisible();

    await page.getByTestId("mesh-file-input").setInputFiles({
      name: "head_sculpt.stl",
      mimeType: "model/stl",
      buffer: Buffer.from(TEST_STL, "utf8"),
    });

    await expect(page.getByTestId("mesh-loaded-info")).toContainText("head_sculpt.stl");
    await expect(page.getByTestId("mesh-loaded-info")).toContainText("2 triangoli");

    const scaleToggle = page.getByTestId("mesh-scale-toggle");
    await expect(scaleToggle).toBeChecked();
    await scaleToggle.uncheck();
    await expect(scaleToggle).not.toBeChecked();

    await page.getByTestId("remove-mesh-btn").click();
    await expect(page.getByTestId("mesh-loaded-info")).toBeHidden();
  });
});
