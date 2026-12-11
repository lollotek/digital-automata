import { expect, type Page, test } from "@playwright/test";

async function withoutFilePickers(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
}

async function downloadBytes(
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

test.describe("M7: backend locale build123d ed export STEP / ZIP", () => {
  test("rileva il backend online ed esporta STEP singolo (con mozzo/boccola) e pacchetto ZIP", async ({
    page,
  }) => {
    await withoutFilePickers(page);
    await page.goto("/");

    await expect(page.getByTestId("backend-status")).toHaveAttribute("data-state", "online", {
      timeout: 15_000,
    });

    await page.getByTestId("open-example").click();
    await expect(page.getByTestId("validity")).toHaveAttribute("data-valid", "true");

    await page.getByTestId("open-export").click();
    await expect(page.getByTestId("export-dialog")).toBeVisible();
    await expect(page.getByTestId("export-backend-offline")).toHaveCount(0);
    await expect(page.getByTestId("export-thumb-gear_main_to_cam_driver")).toBeVisible();
    await expect(page.getByTestId("export-thumb-shaft_main")).toBeVisible();
    await expect(page.getByTestId("export-thumb-bushing_shaft_main")).toBeVisible();

    // 1. Export STEP di una boccola (veloce e verifica il round-trip PWA → FastAPI → build123d)
    const bushingStep = await downloadBytes(page, () =>
      page.getByTestId("export-step-bushing_shaft_main").click(),
    );
    expect(bushingStep.name).toBe("bushing_shaft_main.step");
    expect(bushingStep.bytes.subarray(0, 13).toString("ascii")).toBe("ISO-10303-21;");
    await expect(page.getByTestId("export-status")).toContainText("STEP");
    await expect(page.getByTestId("export-status")).toContainText("mm³");

    // 2. Export STEP della ruota cilindrica (con mozzo e foro a D)
    const gearStep = await downloadBytes(page, () =>
      page.getByTestId("export-step-gear_main_to_cam_driver").click(),
    );
    expect(gearStep.name).toBe("gear_main_to_cam_driver.step");
    expect(gearStep.bytes.subarray(0, 13).toString("ascii")).toBe("ISO-10303-21;");

    // 3. Pacchetto STEP (.zip) dell'intero esempio v0.6
    const zipBundle = await downloadBytes(page, () =>
      page.getByTestId("export-step-bundle").click(),
    );
    expect(zipBundle.name).toBe("pedestal_head_and_leg_step.zip");
    expect(zipBundle.bytes.subarray(0, 2).toString("ascii")).toBe("PK");
    await expect(page.getByTestId("export-status")).toContainText("manifest.json");
  });

  test("esporta ruota conica a 90° in STEP e STL dal backend", async ({ page }) => {
    await withoutFilePickers(page);
    await page.goto("/");

    await expect(page.getByTestId("backend-status")).toHaveAttribute("data-state", "online", {
      timeout: 15_000,
    });

    await page.getByTestId("examples-menu").click();
    await page.getByTestId("example-wall_bevel_and_linkages").click();
    await expect(page.getByTestId("validity")).toHaveAttribute("data-valid", "true");

    await page.getByTestId("open-export").click();
    await expect(page.getByTestId("export-part-bevel_in_to_vert_driver")).toBeVisible();

    const bevelStep = await downloadBytes(page, () =>
      page.getByTestId("export-step-bevel_in_to_vert_driver").click(),
    );
    expect(bevelStep.name).toBe("bevel_in_to_vert_driver.step");
    expect(bevelStep.bytes.subarray(0, 13).toString("ascii")).toBe("ISO-10303-21;");

    const bevelStl = await downloadBytes(page, () =>
      page.getByTestId("export-bevel-stl-bevel_in_to_vert_driver").click(),
    );
    expect(bevelStl.name).toBe("bevel_in_to_vert_driver.stl");
    expect(bevelStl.bytes.byteLength).toBeGreaterThan(84);
    const triCount = bevelStl.bytes.readUInt32LE(80);
    expect(triCount).toBeGreaterThan(100);
    expect(bevelStl.bytes.byteLength).toBe(84 + triCount * 50);
  });

  test("degrada in modo pulito quando il backend è offline (SVG/DXF/STL restano attivi)", async ({
    page,
  }) => {
    await withoutFilePickers(page);
    await page.route("**/api/health", (route) => route.abort());
    await page.goto("/");

    await expect(page.getByTestId("backend-status")).toHaveAttribute("data-state", "offline");
    await page.getByTestId("open-example").click();
    await page.getByTestId("open-export").click();

    await expect(page.getByTestId("export-backend-offline")).toBeVisible();
    await expect(page.getByTestId("export-step-bundle")).toBeDisabled();
    await expect(page.getByTestId("export-step-gear_main_to_cam_driver")).toBeDisabled();
    await expect(page.getByTestId("export-svg-gear_main_to_cam_driver")).toBeEnabled();
    await expect(page.getByTestId("export-stl-gear_main_to_cam_driver")).toBeEnabled();
  });
});
