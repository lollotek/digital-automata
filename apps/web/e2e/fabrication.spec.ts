import { expect, type Page, test } from "@playwright/test";

async function withoutFilePickers(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
}

async function downloadText(
  page: Page,
  trigger: () => Promise<void>,
): Promise<{ name: string; bytes: Buffer }> {
  const downloadPromise = page.waitForEvent("download");
  await trigger();
  const download = await downloadPromise;
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(Buffer.from(c));
  return { name: download.suggestedFilename(), bytes: Buffer.concat(chunks) };
}

test.describe("M5a: calibrazione, raccordi ed export offline SVG/DXF/STL/IR", () => {
  test("applica un provino alle tolleranze globali ed esporta SVG, DXF, STL (manifold-3d) e IR JSON", async ({
    page,
  }) => {
    await withoutFilePickers(page);
    await page.goto("/");
    await page.getByTestId("open-example").click();
    await expect(page.getByTestId("validity")).toHaveAttribute("data-valid", "true");

    // 1. Provino di calibrazione: seleziona `test_sheet_01` e applica alle tolleranze globali
    await page.getByTestId("tree-calibration_tests-0").click();
    await expect(page.getByTestId("apply-calibration")).toBeVisible();
    await page.getByTestId("apply-calibration").click();

    // 2. Apri pannello Esporta offline
    await page.getByTestId("open-export").click();
    await expect(page.getByTestId("export-dialog")).toBeVisible();
    await expect(page.getByTestId("export-part-gear_main_to_cam_driver")).toBeVisible();

    // 3. Export SVG 1:1
    const svg = await downloadText(page, () =>
      page.getByTestId("export-svg-gear_main_to_cam_driver").click(),
    );
    expect(svg.name).toBe("gear_main_to_cam_driver.svg");
    expect(svg.bytes.toString("utf8")).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg.bytes.toString("utf8")).toMatch(/width="[\d.]+mm"/);

    // 4. Export DXF 1:1
    const dxf = await downloadText(page, () =>
      page.getByTestId("export-dxf-gear_main_to_cam_driver").click(),
    );
    expect(dxf.name).toBe("gear_main_to_cam_driver.dxf");
    expect(dxf.bytes.toString("utf8")).toContain("LWPOLYLINE");

    // 5. Export STL binario via manifold-3d WASM nel browser
    const stl = await downloadText(page, () =>
      page.getByTestId("export-stl-gear_main_to_cam_driver").click(),
    );
    expect(stl.name).toBe("gear_main_to_cam_driver.stl");
    expect(stl.bytes.byteLength).toBeGreaterThan(84);
    const triCount = stl.bytes.readUInt32LE(80);
    expect(triCount).toBeGreaterThan(50);
    expect(stl.bytes.byteLength).toBe(84 + triCount * 50);
    await expect(page.getByTestId("export-status")).toContainText("watertight");

    // 6. Export IR JSON
    const irFile = await downloadText(page, () => page.getByTestId("export-ir-json").click());
    expect(irFile.name).toMatch(/\.ir\.json$/);
    const ir = JSON.parse(irFile.bytes.toString("utf8")) as {
      ir_version: number;
      parts: unknown[];
    };
    expect(ir.ir_version).toBe(1);
    expect(ir.parts.length).toBeGreaterThan(5);
  });
});
