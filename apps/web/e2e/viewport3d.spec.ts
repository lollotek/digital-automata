import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";

const FIXTURES_DIR = new URL("../../../fixtures/", import.meta.url);

async function withoutFilePickers(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
}

async function openExample(page: Page) {
  await page.goto("/");
  await page.getByTestId("open-example").click();
  await expect(page.getByTestId("plane-view")).toBeVisible();
  await expect(page.getByTestId("viewport-3d")).toBeVisible();
  await expect(page.locator('[data-testid="viewport-3d"] canvas')).toBeVisible();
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
  await expect(page.getByTestId("viewport-3d")).toBeVisible();
  await expect(page.locator('[data-testid="viewport-3d"] canvas')).toBeVisible();
  await expect(page.getByTestId("validity")).toHaveAttribute("data-valid", "true");
}

test.describe("viewport 3D e layout affiancato 2D + 3D (M3)", () => {
  test("mostra 2D e 3D affiancati con canvas WebGL; i toggle mantengono sempre almeno una vista", async ({
    page,
  }) => {
    await openExample(page);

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

  test("tutti e 4 gli stili spigoli nascosti (D010), Home, Zone ed Esploso funzionano live", async ({
    page,
  }, testInfo) => {
    await openExample(page);
    const vp = page.getByTestId("viewport-3d");
    await expect(vp).toHaveAttribute("data-hidden-edges", "dashed_translucent");
    await expect(vp).toHaveAttribute("data-explode", "0.00");

    // I 4 stili D010: dashed_translucent (default), dashed, visible, hidden
    const styles: Array<[string, string]> = [
      ["dashed_translucent", "Tratteggiati semitrasparenti"],
      ["dashed", "Tratteggiati"],
      ["visible", "Visibili pieni"],
      ["hidden", "Nascosti"],
    ];

    for (const [style, label] of styles) {
      if (style !== "dashed_translucent") {
        await page.getByTestId("open-settings").click();
        await page.getByTestId("hidden-edges").click();
        await page.getByTestId(`hidden-edges-${style}`).click();
        await page.keyboard.press("Escape");
      }
      await expect(vp).toHaveAttribute("data-hidden-edges", style);
      await expect(page.getByTestId("viewport-hidden-style")).toHaveText(label);
      const shot = await vp.screenshot({ animations: "disabled" });
      expect(shot.byteLength).toBeGreaterThan(1000);
      await testInfo.attach(`viewport3d-${style}`, { body: shot, contentType: "image/png" });
    }

    // Ripristina lo stile di default per il resto del test
    await page.getByTestId("open-settings").click();
    await page.getByTestId("hidden-edges").click();
    await page.getByTestId("hidden-edges-dashed_translucent").click();
    await page.keyboard.press("Escape");

    // Pulsante Zone
    const zones = page.getByTestId("viewport-zones");
    await expect(zones).toHaveAttribute("aria-pressed", "true");
    await zones.click();
    await expect(zones).toHaveAttribute("aria-pressed", "false");
    await zones.click();
    await expect(zones).toHaveAttribute("aria-pressed", "true");

    // Slider Esploso (step = 0.05 → 4 pressioni = 0.20)
    const sliderThumb = page.getByTestId("viewport-explode").getByRole("slider");
    await sliderThumb.focus();
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("ArrowRight");
    }
    await expect(vp).toHaveAttribute("data-explode", "0.20");
    await testInfo.attach("viewport3d-exploded", {
      body: await vp.screenshot({ animations: "disabled" }),
      contentType: "image/png",
    });

    // Pulsante Home isometrica
    await page.getByTestId("viewport-home").click();
    await expect(vp.locator("canvas")).toBeVisible();
  });

  test("apre coniche e i 3 benchmark M3 in 3D senza errori", async ({ page }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await withoutFilePickers(page);
    await page.goto("/");

    const files = [
      "wall_bevel_and_linkages.automa.json",
      "benchmark_koi_wave.automa.json",
      "benchmark_dino_walk.automa.json",
      "benchmark_hand_crank_bird.automa.json",
    ];

    for (const file of files) {
      await openFixture(page, file);
      const vp = page.getByTestId("viewport-3d");
      const shot = await vp.screenshot({ animations: "disabled" });
      expect(shot.byteLength).toBeGreaterThan(1000);
      await testInfo.attach(`viewport3d-${file.replace(".automa.json", "")}`, {
        body: shot,
        contentType: "image/png",
      });
    }

    expect(errors).toEqual([]);
  });

  test("riproduzione continua avanza θ senza blocchi del main thread", async ({
    page,
  }, testInfo) => {
    await openExample(page);
    await page.getByTestId("rewind").click();
    await expect(page.getByTestId("theta-input")).toHaveValue("0");

    await page.getByTestId("play").click();
    const stats = await page.evaluate(
      () =>
        new Promise<{ frames: number; elapsedMs: number }>((resolve) => {
          let frames = 0;
          const start = performance.now();
          const tick = (now: number) => {
            frames++;
            if (now - start >= 500) {
              resolve({ frames, elapsedMs: now - start });
            } else {
              requestAnimationFrame(tick);
            }
          };
          requestAnimationFrame(tick);
        }),
    );
    await page.getByTestId("play").click();

    const fps = (stats.frames * 1000) / Math.max(stats.elapsedMs, 1);
    testInfo.annotations.push({
      type: "perf",
      description: `playback ~${fps.toFixed(1)} fps (${stats.frames} frames in ${Math.round(stats.elapsedMs)} ms)`,
    });
    expect(stats.frames).toBeGreaterThanOrEqual(5);

    const thetaText = await page.getByTestId("theta-input").inputValue();
    expect(Number(thetaText.replace(",", "."))).toBeGreaterThan(0);
  });
});
