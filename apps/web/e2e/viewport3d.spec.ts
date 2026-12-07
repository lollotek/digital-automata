import { expect, type Page, test } from "@playwright/test";

async function openExample(page: Page) {
  await page.goto("/");
  await page.getByTestId("open-example").click();
  await expect(page.getByTestId("plane-view")).toBeVisible();
  await expect(page.getByTestId("viewport-3d")).toBeVisible();
}

test.describe("viewport 3D e layout affiancato 2D + 3D (M3)", () => {
  test("mostra 2D e 3D affiancati con canvas WebGL; i toggle mantengono sempre almeno una vista", async ({
    page,
  }) => {
    await openExample(page);
    await expect(page.locator('[data-testid="viewport-3d"] canvas')).toBeVisible();

    const toggle2D = page.getByTestId("toggle-2d");
    const toggle3D = page.getByTestId("toggle-3d");
    await expect(toggle2D).toHaveAttribute("aria-pressed", "true");
    await expect(toggle3D).toHaveAttribute("aria-pressed", "true");

    // Nascondere 2D lascia attiva solo la 3D
    await toggle2D.click();
    await expect(page.getByTestId("plane-view")).toBeHidden();
    await expect(page.getByTestId("viewport-3d")).toBeVisible();

    // Provare a nascondere anche la 3D riattiva automaticamente la 2D (mai viewport vuota)
    await toggle3D.click();
    await expect(page.getByTestId("viewport-3d")).toBeHidden();
    await expect(page.getByTestId("plane-view")).toBeVisible();

    // Riattivare la 3D ripristina il layout affiancato
    await toggle3D.click();
    await expect(page.getByTestId("plane-view")).toBeVisible();
    await expect(page.getByTestId("viewport-3d")).toBeVisible();
  });

  test("Home, Zone e stile spigoli nascosti dalle Impostazioni si riflettono nella viewport 3D", async ({
    page,
  }) => {
    await openExample(page);
    const vp = page.getByTestId("viewport-3d");
    await expect(vp).toHaveAttribute("data-hidden-edges", "dashed_translucent");
    await expect(vp).toHaveAttribute("data-explode", "0.00");

    // Pulsanti Home e Zone
    await page.getByTestId("viewport-home").click();
    const zones = page.getByTestId("viewport-zones");
    await expect(zones).toHaveAttribute("aria-pressed", "true");
    await zones.click();
    await expect(zones).toHaveAttribute("aria-pressed", "false");

    // Cambio stile spigoli nascosti nelle Impostazioni → data-hidden-edges si aggiorna live
    await page.getByTestId("open-settings").click();
    await page.getByTestId("hidden-edges").click();
    await page.getByTestId("hidden-edges-hidden").click();
    await page.keyboard.press("Escape");
    await expect(vp).toHaveAttribute("data-hidden-edges", "hidden");
    await expect(page.getByTestId("viewport-hidden-style")).toHaveText("Nascosti");
  });
});
