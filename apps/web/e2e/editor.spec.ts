import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { storedSettings } from "./helpers";

const fixturePath = new URL("../../../fixtures/pedestal_head_and_leg.automa.json", import.meta.url);
const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));

/** Senza la File System Access API la PWA ripiega su input file e download (testabili). */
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
  await expect(page.getByTestId("tree-mechanisms-1")).toBeVisible();
}

/** Campo numerico per percorso del documento. */
const field = (page: Page, path: string) => page.locator(`[data-path="${path}"]`);

test.describe("editor dei parametri", () => {
  test("mostra Grashof e angolo di trasmissione del 4-bar dell'esempio", async ({ page }) => {
    await openExample(page);
    await page.getByTestId("tree-mechanisms-1").click();
    await expect(page.getByTestId("item-title")).toHaveText("Meccanismi · leg_4bar");
    const derived = page.getByTestId("derived");
    await expect(derived).toContainText("manovella-bilanciere");
    await expect(derived).toContainText("44,36° – 85,32°");
    await expect(page.getByTestId("validity")).toHaveAttribute("data-valid", "true");
  });

  test("una modifica aggiorna la diagnostica; annulla e ripeti", async ({ page }) => {
    await openExample(page);
    await page.getByTestId("tree-mechanisms-1").click();
    const crank = field(page, "mechanisms[1].crank");
    await crank.fill("35");
    await crank.press("Enter");
    await expect(page.getByTestId("validity")).toHaveAttribute("data-valid", "false");
    await expect(
      page.getByTestId("issues").locator('[data-code="four_bar_not_closing"]'),
    ).toBeVisible();
    await expect(page.getByTestId("file-name")).toHaveAttribute("data-dirty", "true");

    await page.getByTestId("undo").click();
    await expect(crank).toHaveValue("10");
    await expect(page.getByTestId("validity")).toHaveAttribute("data-valid", "true");
    await expect(page.getByTestId("file-name")).toHaveAttribute("data-dirty", "false");

    await page.getByTestId("redo").click();
    await expect(crank).toHaveValue("35");
  });

  test("campo numerico: la bozza non si applica finché non si conferma", async ({ page }) => {
    await openExample(page);
    await page.getByTestId("tree-mechanisms-1").click();
    const coupler = field(page, "mechanisms[1].coupler");
    await coupler.fill("4");
    // Mentre si scrive, il valore del progetto resta 40.
    await expect(page.getByTestId("undo")).toBeDisabled();
    await coupler.press("Escape");
    await expect(coupler).toHaveValue("40");
    await coupler.fill("abc");
    await coupler.press("Enter");
    await expect(coupler).toHaveValue("40");
    await expect(coupler).toHaveAttribute("aria-invalid", "true");
    await coupler.fill("41,5");
    await coupler.press("Enter");
    await expect(coupler).toHaveValue("41.5");
    await expect(page.getByTestId("undo")).toBeEnabled();
  });

  test("salva un file che, riletto, è lo stesso progetto", async ({ page }) => {
    await withoutFilePickers(page);
    await openExample(page);
    const download = page.waitForEvent("download");
    await page.getByTestId("save-project").click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/\.automa\.json$/);
    const text = readFileSync(await file.path(), "utf8");
    expect(JSON.parse(text)).toEqual(fixture);
    await expect(page.getByTestId("file-name")).toHaveAttribute("data-dirty", "false");
  });

  test("apre un file e propone la quota corretta della ruota conica", async ({ page }) => {
    await withoutFilePickers(page);
    await page.goto("/");
    const doc = structuredClone(fixture);
    doc.shafts.push({
      id: "shaft_side",
      // Incide l'albero principale ((0, −15, 20), asse X) nel vertice x = 0.
      position: [0, -15, 20],
      axis: [0, 0, 1],
      span: [0, 30],
      diameter: 4,
      material: "steel_rod",
      placement: "internal",
    });
    doc.transmissions.push({
      id: "bevel_side",
      kind: "bevel_pair_90",
      driver_shaft_id: "shaft_main",
      driven_shaft_id: "shaft_side",
      axial_position: 10,
      module: 1,
      pressure_angle_deg: 20,
      face_width: 4,
      teeth_driver: 16,
      teeth_driven: 32,
    });
    const chooser = page.waitForEvent("filechooser");
    await page.getByTestId("open-project").click();
    await (await chooser).setFiles({
      name: "conica.automa.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(doc)),
    });
    await expect(page.getByTestId("file-name")).toContainText("conica.automa.json");
    await page.getByTestId("tree-transmissions-1").click();
    await expect(
      page.getByTestId("issues").locator('[data-code="bevel_apex_mismatch"]'),
    ).toBeVisible();
    await page.getByTestId("apply-bevel-position").click();
    await expect(
      page.getByTestId("issues").locator('[data-code="bevel_apex_mismatch"]'),
    ).toHaveCount(0);
    await expect(field(page, "transmissions[1].axial_position")).not.toHaveValue("10");
  });
});

test.describe("Impostazioni: campi numerici", () => {
  test("un valore parziale o vuoto non viene applicato", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("open-settings").click();
    const step = page.getByTestId("setting-base_step_deg");
    const before = await step.inputValue();
    await step.fill("");
    await step.press("Tab");
    await expect(step).toHaveValue(before);
    await expect(page.getByRole("alert")).toHaveCount(0);
    // Fuori intervallo (> 90°): rifiutato, il campo torna al valore precedente.
    await step.fill("120");
    await step.press("Enter");
    await expect(step).toHaveValue(before);
    await step.fill("1,5");
    await step.press("Enter");
    await expect(step).toHaveValue("1.5");
    // La scrittura in IndexedDB è asincrona: si ricarica solo quando è avvenuta.
    await expect.poll(async () => (await storedSettings(page))?.simulation.base_step_deg).toBe(1.5);
    await page.keyboard.press("Escape");
    await page.reload();
    await page.getByTestId("open-settings").click();
    await expect(page.getByTestId("setting-base_step_deg")).toHaveValue("1.5");
  });

  test("Esc su una bozza annulla il campo senza chiudere il dialog", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("open-settings").click();
    const step = page.getByTestId("setting-base_step_deg");
    const before = await step.inputValue();
    await step.fill("7");
    await step.press("Escape");
    await expect(step).toHaveValue(before);
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
});

test("aggiunge un elemento da una sezione vuota dell'albero", async ({ page }) => {
  await openExample(page);
  await page.getByTestId("add-calibration_tests").click();
  await expect(page.getByTestId("item-title")).toHaveText("Provini · test");
  await expect(page.getByTestId("tree-calibration_tests-0")).toBeVisible();
  await page.getByTestId("add-mechanisms").click();
  await expect(page.getByTestId("item-title")).toHaveText("Meccanismi · mechanism");
  await expect(page.getByTestId("issues").locator('[data-code="duplicate_id"]')).toHaveCount(0);
});

test("Ctrl+Z funziona dopo un checkbox e gli array/sezioni facoltativi si possono togliere", async ({
  page,
}) => {
  await openExample(page);
  await page.getByTestId("tree-mechanisms-1").click();
  const enabled = field(page, "mechanisms[1].enabled");
  await expect(enabled).toBeChecked();
  await enabled.click();
  await expect(enabled).not.toBeChecked();
  // Focus sul checkbox: Ctrl+Z deve comunque annullare.
  await page.keyboard.press("Control+z");
  await expect(enabled).toBeChecked();

  // Rimozione dell'array facoltativo `keys` su un moto.
  await page.getByTestId("tree-motions-0").click();
  await page.getByRole("button", { name: "Togli chiavi" }).click();
  await expect(page.getByRole("button", { name: /Aggiungi chiavi/i })).toBeVisible();

  // Rimozione della sezione facoltativa `simulation_overrides`.
  await page.getByTestId("tree-simulation_overrides").click();
  await page.getByRole("button", { name: "Togli soglie del progetto" }).click();
  await expect(page.getByRole("button", { name: "Aggiungi soglie del progetto" })).toBeVisible();
});
