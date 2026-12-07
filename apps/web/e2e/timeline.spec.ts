import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";

const fixturePath = new URL("../../../fixtures/pedestal_head_and_leg.automa.json", import.meta.url);
const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));

async function openExample(page: Page) {
  await page.goto("/");
  await page.getByTestId("open-example").click();
  await expect(page.getByTestId("plane-view")).toBeVisible();
}

const theta = (page: Page) => page.getByTestId("theta-input");

test.describe("timeline e vista 2D (criterio di completamento M1)", () => {
  test("l'esempio si anima sul periodo di 720°, mostra Grashof e μ e si salva identico", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const w = window as unknown as Record<string, unknown>;
      delete w.showSaveFilePicker;
    });
    await openExample(page);
    await expect(page.getByTestId("period")).toHaveAttribute("data-period", "720");
    // Il primo piano disegnabile è ora la camma; passiamo al 4-bar per verificare Grashof e μ.
    await expect(page.getByTestId("plane-view")).toHaveAttribute("data-plane", "m:cam_head");
    await page.getByTestId("plane-tab-m:leg_4bar").click();
    await expect(page.getByTestId("plane-view")).toHaveAttribute("data-plane", "m:leg_4bar");

    const info = page.getByTestId("plane-info-leg_4bar");
    await expect(info.getByTestId("grashof")).toHaveText("manovella-bilanciere");
    await expect(info.getByTestId("mu-range")).toContainText("44,4°–85,3°");
    await expect(info.getByTestId("mu-current")).toHaveText("μ = 44,4°");

    // Scrub: a θ = 180° (manovella opposta al perno a terra) μ è massimo; si arriva a 720°.
    const scrubber = page.getByTestId("scrubber");
    await scrubber.fill("180");
    await expect(info.getByTestId("mu-current")).toHaveText("μ = 85,3°");
    await scrubber.fill("720");
    await expect(theta(page)).toHaveValue("720");
    await expect(info.getByTestId("mu-current")).toHaveText("μ = 44,4°");

    // Riproduzione: θ avanza e riparte da capo dopo la fine del periodo.
    await page.getByTestId("play").click();
    await expect.poll(async () => Number(await theta(page).inputValue())).toBeGreaterThan(0);
    await expect.poll(async () => Number(await theta(page).inputValue())).toBeLessThan(720);
    await page.getByTestId("play").click();
    await expect(page.getByTestId("play")).toHaveAttribute("aria-pressed", "false");

    // Animare non modifica il progetto: il file salvato è lo stesso documento.
    await expect(page.getByTestId("file-name")).toHaveAttribute("data-dirty", "false");
    const download = page.waitForEvent("download");
    await page.getByTestId("save-project").click();
    const text = readFileSync(await (await download).path(), "utf8");
    expect(JSON.parse(text)).toEqual(fixture);
  });

  test("passo-passo e θ digitato", async ({ page }) => {
    await openExample(page);
    await page.getByTestId("step-back").click();
    await expect(theta(page)).toHaveValue("718");
    await page.getByTestId("step-forward").click();
    await page.getByTestId("step-forward").click();
    await expect(theta(page)).toHaveValue("2");
    await theta(page).fill("90,5");
    await theta(page).press("Enter");
    await expect(page.getByTestId("scrubber")).toHaveValue("90.5");
    await page.getByTestId("scrubber").press("ArrowRight");
    await expect(theta(page)).toHaveValue("92.5");
    await page.getByTestId("scrubber").press("ArrowLeft");
    await theta(page).fill("900");
    await theta(page).press("Enter");
    await expect(theta(page)).toHaveValue("90.5");
    await page.getByTestId("rewind").click();
    await expect(theta(page)).toHaveValue("0");
  });

  test("ruote cilindriche: profili a evolvente e rotazioni degli alberi", async ({ page }) => {
    await openExample(page);
    await page.getByTestId("plane-tab-t:gear_main_to_cam").click();
    const view = page.getByTestId("plane-view");
    await expect(view).toHaveAttribute("data-plane", "t:gear_main_to_cam");
    await expect(view.locator("polygon[data-gear-teeth='18']")).toHaveCount(1);
    await expect(view.locator("polygon[data-gear-teeth='36']")).toHaveCount(1);
    await theta(page).fill("90");
    await theta(page).press("Enter");
    // Albero principale cw (−90° attorno all'asse), albero della camma a rapporto 1/2.
    await expect(page.getByTestId("plane-info-gear_main_to_cam")).toContainText(
      "shaft_main 270,0° · shaft_cam 45,0°",
    );
  });

  test("selezionare la camma apre la sua vista 2D, mostra alzata, α e limiti di gravità", async ({
    page,
  }) => {
    await openExample(page);
    await page.getByTestId("tree-mechanisms-0").click();
    await expect(page.getByTestId("plane-view")).toHaveAttribute("data-plane", "m:cam_head");
    const camInfo = page.getByTestId("plane-info-cam_head");
    await expect(camInfo.getByTestId("cam-lift")).toContainText("0,00 mm");
    await expect(camInfo.getByTestId("cam-pressure")).toBeVisible();
    // A θ = 360° (camma a 180°) l'alzata è massima (6 mm).
    await theta(page).fill("360");
    await theta(page).press("Enter");
    await expect(camInfo.getByTestId("cam-lift")).toContainText("6,00 mm");
    // Il pannello dei valori calcolati mostra pressione max e limiti di gravità.
    const derived = page.getByTestId("derived");
    await expect(derived).toContainText("17,66°");
    await expect(derived).toContainText("161,3 rpm");
    await expect(derived).toContainText("114,1 con margine");
    // Il moto della camma è valutato dal core: curva e scostamento come per i meccanismi planari.
    await expect(page.getByTestId("motion-label-head_lift")).toContainText("scarto max");
    await expect(page.getByTestId("motion-chart-head_lift")).toBeVisible();
    await expect(page.getByTestId("motion-chart-leg_swing")).toBeVisible();
  });

  test("i marcatori dei problemi portano al θ e all'elemento", async ({ page }) => {
    await openExample(page);
    await page.getByTestId("tree-simulation_overrides").click();
    const min = page.locator('[data-path="simulation_overrides.transmission_angle_min_deg"]');
    await min.fill("50");
    await min.press("Enter");
    const markers = page.getByTestId("marker");
    await expect(markers).toHaveCount(2);
    await markers.nth(1).click();
    await expect(theta(page)).toHaveValue("360");
    await expect(page.getByTestId("item-title")).toHaveText("Meccanismi · leg_4bar");
    await expect(page.getByTestId("plane-info-leg_4bar").getByTestId("mu-current")).toHaveClass(
      /text-alarm/,
    );
  });
});
