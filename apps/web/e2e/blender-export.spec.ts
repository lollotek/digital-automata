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

test.describe("M8: export pacchetto Blender (.zip)", () => {
  test("esporta il pacchetto Blender (.zip) tramite backend locale", async ({ page }) => {
    await withoutFilePickers(page);
    await page.goto("/");

    await expect(page.getByTestId("backend-status")).toHaveAttribute("data-state", "online", {
      timeout: 15_000,
    });

    await page.getByTestId("open-example").click();
    await expect(page.getByTestId("validity")).toHaveAttribute("data-valid", "true");

    await page.getByTestId("open-export").click();
    await expect(page.getByTestId("export-dialog")).toBeVisible();
    await expect(page.getByTestId("export-blender-bundle")).toBeEnabled();

    const bundle = await downloadBytes(page, () =>
      page.getByTestId("export-blender-bundle").click(),
    );
    expect(bundle.name).toBe("pedestal_head_and_leg_blender.zip");
    expect(bundle.bytes.subarray(0, 2).toString("ascii")).toBe("PK");
    await expect(page.getByTestId("export-status")).toContainText("manifest.json");
  });

  test("disabilita il pacchetto Blender quando il backend è offline", async ({ page }) => {
    await withoutFilePickers(page);
    await page.route("**/api/health", (route) => route.abort());
    await page.goto("/");

    await expect(page.getByTestId("backend-status")).toHaveAttribute("data-state", "offline");
    await page.getByTestId("open-example").click();
    await page.getByTestId("open-export").click();

    await expect(page.getByTestId("export-blender-bundle")).toBeDisabled();
  });
});
