import { readFileSync } from "node:fs";
import { expect, type Locator, type Page, test } from "@playwright/test";

const FIXTURES_DIR = new URL("../../../fixtures/", import.meta.url);
// Soglia stretta (0.4%) sul solo canvas WebGL: evita falsi negativi quando il modello
// occupa una piccola area su sfondo bianco, senza dipendere dal rendering dei font HTML.
const SNAPSHOT_OPTS = { animations: "disabled" as const, maxDiffPixelRatio: 0.004 };
// Finestra più grande per le baseline: con la sola viewport 3D il canvas resta abbastanza ampio
// da far vedere silhouette, tratteggi e denti delle ruote.
const BASELINE_VIEWPORT = { width: 1600, height: 1000 };

async function withoutFilePickers(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
}

async function waitRendered(vp: Locator) {
  await expect
    .poll(async () => Number((await vp.getAttribute("data-render-frames")) ?? "0"))
    .toBeGreaterThan(0);
}

/**
 * Nasconde la vista 2D così la viewport 3D occupa tutta la larghezza, e attende che il canvas
 * ridimensionato sia stato ridisegnato. Idempotente: se la 2D è già nascosta non fa nulla.
 */
async function show3DOnly(page: Page) {
  const toggle2D = page.getByTestId("toggle-2d");
  if ((await toggle2D.getAttribute("aria-pressed")) !== "true") return;
  const vp = page.getByTestId("viewport-3d");
  const framesBefore = Number((await vp.getAttribute("data-render-frames")) ?? "0");
  await toggle2D.click();
  await expect(page.getByTestId("plane-view")).toBeHidden();
  await expect
    .poll(async () => Number((await vp.getAttribute("data-render-frames")) ?? "0"))
    .toBeGreaterThan(framesBefore);
}

/**
 * Frazione di larghezza e altezza del canvas occupata dal disegno: riquadro dei pixel che
 * differiscono dallo sfondo (il pixel in alto a sinistra). Richiede `preserveDrawingBuffer`.
 */
async function canvasFill(page: Page): Promise<{ x: number; y: number }> {
  return page.evaluate(async () => {
    const src = document.querySelector<HTMLCanvasElement>('[data-testid="viewport-3d"] canvas');
    if (!src) throw new Error("canvas 3D assente");
    const img = new Image();
    img.src = src.toDataURL("image/png");
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("contesto 2D assente");
    ctx.drawImage(img, 0, 0);
    const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height);
    const bg = [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0];
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const diff =
          Math.abs((data[i] ?? 0) - (bg[0] ?? 0)) +
          Math.abs((data[i + 1] ?? 0) - (bg[1] ?? 0)) +
          Math.abs((data[i + 2] ?? 0) - (bg[2] ?? 0));
        if (diff > 24) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return { x: 0, y: 0 };
    return { x: (maxX - minX + 1) / width, y: (maxY - minY + 1) / height };
  });
}

/** Il disegno riempie il canvas sul lato più vincolante senza toccare i bordi (margine Home). */
async function expectHomeFill(page: Page) {
  const fill = await canvasFill(page);
  expect(Math.max(fill.x, fill.y)).toBeGreaterThan(0.75);
  expect(fill.x).toBeLessThan(0.95);
  expect(fill.y).toBeLessThan(0.95);
}

async function openExample(page: Page) {
  await page.goto("/");
  await page.getByTestId("open-example").click();
  await expect(page.getByTestId("plane-view")).toBeVisible();
  const vp = page.getByTestId("viewport-3d");
  await expect(vp).toBeVisible();
  await expect(vp.locator("canvas")).toBeVisible();
  await waitRendered(vp);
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
  const vp = page.getByTestId("viewport-3d");
  await expect(vp).toBeVisible();
  await expect(vp.locator("canvas")).toBeVisible();
  await expect(page.getByTestId("validity")).toHaveAttribute("data-valid", "true");
  await waitRendered(vp);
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

  test("baseline visive dei 4 stili spigoli nascosti (D010), Home, Zone ed Esploso", async ({
    page,
  }) => {
    await page.setViewportSize(BASELINE_VIEWPORT);
    await openExample(page);
    await show3DOnly(page);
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
      await expect
        .soft(vp.locator("canvas"))
        .toHaveScreenshot(`viewport3d-${style}.png`, SNAPSHOT_OPTS);
    }

    // Ripristina lo stile di default e verifica che soglia spigoli ed esploso predefinito siano esposti
    await page.getByTestId("open-settings").click();
    await expect(page.getByTestId("setting-edge_threshold_deg")).toBeVisible();
    await expect(page.getByTestId("setting-explode_default")).toBeVisible();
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

    // Slider Esploso: verifica che l'esploso aumenti senza dipendere dal passo dello slider
    const sliderThumb = page.getByTestId("viewport-explode").getByRole("slider");
    await sliderThumb.focus();
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("ArrowRight");
    }
    const explodeVal = Number((await vp.getAttribute("data-explode")) ?? "0");
    expect(explodeVal).toBeGreaterThan(0);
    // Home inquadra la scena esplosa così come è mostrata
    await page.getByTestId("viewport-home").click();
    await expect(vp).toHaveAttribute("data-camera-fit", "home");
    await expect
      .soft(vp.locator("canvas"))
      .toHaveScreenshot("viewport3d-exploded.png", SNAPSHOT_OPTS);

    // Pulsante Home isometrica
    await page.getByTestId("viewport-home").click();
    await expect(vp.locator("canvas")).toBeVisible();
  });

  test("baseline visive di coniche e dei 4 benchmark in 3D senza errori", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await withoutFilePickers(page);
    await page.setViewportSize(BASELINE_VIEWPORT);
    await page.goto("/");

    const files = [
      "wall_bevel_and_linkages.automa.json",
      "benchmark_woodpecker.automa.json",
      "benchmark_koi_wave.automa.json",
      "benchmark_dino_walk.automa.json",
      "benchmark_hand_crank_bird.automa.json",
    ];

    for (const file of files) {
      await openFixture(page, file);
      await show3DOnly(page);
      const vp = page.getByTestId("viewport-3d");
      const base = file.replace(".automa.json", "");
      await expect
        .soft(vp.locator("canvas"))
        .toHaveScreenshot(`viewport3d-${base}.png`, SNAPSHOT_OPTS);
    }

    expect(errors).toEqual([]);
  });

  test("soglia spigoli ed esploso predefinito delle Impostazioni agiscono sulla viewport 3D", async ({
    page,
  }) => {
    await openExample(page);
    const vp = page.getByTestId("viewport-3d");
    await expect(vp).toHaveAttribute("data-edge-threshold", "20");
    await expect(vp).toHaveAttribute("data-explode", "0.00");

    await page.getByTestId("open-settings").click();

    // Soglia fuori intervallo (1–90°): rifiutata, il valore resta quello precedente
    const threshold = page.getByTestId("setting-edge_threshold_deg");
    await threshold.fill("120");
    await threshold.press("Enter");
    await expect(threshold).toHaveValue("20");
    await expect(vp).toHaveAttribute("data-edge-threshold", "20");

    // Soglia valida: la viewport ricalcola gli spigoli e torna a disegnare
    const framesBefore = Number((await vp.getAttribute("data-render-frames")) ?? "0");
    await threshold.fill("45");
    await threshold.press("Enter");
    await expect(vp).toHaveAttribute("data-edge-threshold", "45");
    await expect
      .poll(async () => Number((await vp.getAttribute("data-render-frames")) ?? "0"))
      .toBeGreaterThan(framesBefore);

    // Esploso predefinito: due passi da tastiera (0,05 ciascuno) riallineano lo slider della viewport
    const explodeThumb = page.getByTestId("setting-explode_default").getByRole("slider");
    await explodeThumb.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(explodeThumb).toHaveAttribute("aria-valuenow", "0.1");
    await page.keyboard.press("Escape");
    await expect(vp).toHaveAttribute("data-explode", "0.10");

    // Le Impostazioni sono persistite: dopo il ricaricamento la viewport parte già esplosa
    await openExample(page);
    await expect(vp).toHaveAttribute("data-edge-threshold", "45");
    await expect(vp).toHaveAttribute("data-explode", "0.10");
  });

  test("Home riempie il canvas e si riadatta al resize finché la camera non viene mossa", async ({
    page,
  }) => {
    await openExample(page);
    const vp = page.getByTestId("viewport-3d");
    const canvas = vp.locator("canvas");
    await expect(vp).toHaveAttribute("data-camera-fit", "home");
    await expectHomeFill(page);
    const zoomSplit = await vp.getAttribute("data-camera-zoom");

    // Canvas più largo (solo 3D): la camera non è stata toccata, quindi reinquadra da sola
    await show3DOnly(page);
    await expect(vp).not.toHaveAttribute("data-camera-zoom", zoomSplit ?? "");
    await expect(vp).toHaveAttribute("data-camera-fit", "home");
    await expectHomeFill(page);

    // Orbita con il mouse: da qui in poi il resize non cambia più la vista
    const box = await canvas.boundingBox();
    if (!box) throw new Error("canvas senza dimensioni");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2 + 20, { steps: 5 });
    await page.mouse.up();
    await expect(vp).toHaveAttribute("data-camera-fit", "manual");
    const zoomManual = await vp.getAttribute("data-camera-zoom");
    await page.getByTestId("toggle-2d").click();
    await expect(page.getByTestId("plane-view")).toBeVisible();
    await expect(vp).toHaveAttribute("data-camera-fit", "manual");
    await expect(vp).toHaveAttribute("data-camera-zoom", zoomManual ?? "");

    // Home riporta l'inquadratura esatta sul canvas attuale
    await page.getByTestId("viewport-home").click();
    await expect(vp).toHaveAttribute("data-camera-fit", "home");
    await expect(vp).toHaveAttribute("data-camera-zoom", zoomSplit ?? "");
    await expectHomeFill(page);
  });

  test("menu a tendina Esempi apre direttamente un benchmark in 3D", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("examples-menu").click();
    await page.getByTestId("example-benchmark_koi_wave").click();
    const vp = page.getByTestId("viewport-3d");
    await expect(vp).toBeVisible();
    await expect(vp.locator("canvas")).toBeVisible();
    await waitRendered(vp);
    await expect(page.getByTestId("validity")).toHaveAttribute("data-valid", "true");
    await expect(page.getByTestId("period")).toHaveAttribute("data-period", "360");
  });

  test("riproduzione continua misura i render WebGL effettivi senza blocchi", async ({
    page,
  }, testInfo) => {
    await openExample(page);
    const vp = page.getByTestId("viewport-3d");
    await page.getByTestId("rewind").click();
    await expect(page.getByTestId("theta-input")).toHaveValue("0");

    const framesBefore = Number((await vp.getAttribute("data-render-frames")) ?? "0");
    const t0 = await page.evaluate(() => performance.now());
    await page.getByTestId("play").click();
    await page.waitForTimeout(600);
    await page.getByTestId("play").click();
    const t1 = await page.evaluate(() => performance.now());
    const framesAfter = Number((await vp.getAttribute("data-render-frames")) ?? "0");

    const rendered = framesAfter - framesBefore;
    const elapsedMs = Math.max(t1 - t0, 1);
    const fps = (rendered * 1000) / elapsedMs;
    testInfo.annotations.push({
      type: "perf",
      description: `WebGL render ~${fps.toFixed(1)} fps (${rendered} render in ${Math.round(elapsedMs)} ms)`,
    });

    // In CI headless (SwiftShader software WebGL) verifica avanzamento continuo senza blocchi;
    // in locale con accelerazione hardware verifica la soglia M3 (>= 50 fps).
    if (process.env.CI) {
      expect(rendered).toBeGreaterThanOrEqual(5);
    } else {
      expect(fps).toBeGreaterThanOrEqual(50);
    }

    const thetaText = await page.getByTestId("theta-input").inputValue();
    expect(Number(thetaText.replace(",", "."))).toBeGreaterThan(0);
  });
});
