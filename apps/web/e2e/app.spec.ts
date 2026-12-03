import { expect, test } from "@playwright/test";
import { storedSettings } from "./helpers";

test.describe("guscio della PWA", () => {
  test("si apre con le aree principali", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveTitle("Digital Automata");
    await expect(page.getByRole("heading", { name: "Digital Automata" })).toBeVisible();
    await expect(page.getByRole("complementary", { name: "Editor del progetto" })).toBeVisible();
    await expect(page.getByRole("main", { name: "Viewport" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Timeline" })).toBeVisible();
  });

  test("funziona senza backend e lo segnala", async ({ page }) => {
    await page.route("**/api/health", (route) => route.abort());
    await page.goto("/");
    await expect(page.getByTestId("backend-status")).toHaveAttribute("data-state", "offline");
  });

  test("è installabile: manifest e service worker", async ({ page, request }) => {
    await page.goto("/");
    const href = await page.locator('link[rel="manifest"]').getAttribute("href");
    expect(href).toBeTruthy();
    const manifest = await (await request.get(`/${href?.replace(/^\//, "")}`)).json();
    expect(manifest).toMatchObject({ name: "Digital Automata", lang: "it", display: "standalone" });
    const registered = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready;
      return reg.active !== null;
    });
    expect(registered).toBe(true);
  });
});

test.describe("Impostazioni", () => {
  test("spigoli nascosti tratteggiati semitrasparenti di default (D010)", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("edge-preview")).toHaveAttribute(
      "data-hidden-style",
      "dashed_translucent",
    );
  });

  test("una modifica sopravvive al ricaricamento", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("open-settings").click();
    await page.getByTestId("hidden-edges").click();
    await page.getByTestId("hidden-edges-hidden").click();
    await page.keyboard.press("Escape");

    const preview = page.getByTestId("edge-preview");
    await expect(preview).toHaveAttribute("data-hidden-style", "hidden");
    await expect(preview.locator("line[data-hidden]")).toHaveCount(0);

    await expect
      .poll(async () => (await storedSettings(page))?.viewport.hidden_edges)
      .toBe("hidden");
    await page.reload();
    await expect(page.getByTestId("edge-preview")).toHaveAttribute("data-hidden-style", "hidden");
  });

  test("Ripristina predefiniti torna allo stile di default", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("open-settings").click();
    await page.getByTestId("hidden-edges").click();
    await page.getByTestId("hidden-edges-visible").click();
    await page.getByTestId("reset-settings").click();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("edge-preview")).toHaveAttribute(
      "data-hidden-style",
      "dashed_translucent",
    );
  });

  test("esporta settings.json e rifiuta un file non valido", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("open-settings").click();

    const download = page.waitForEvent("download");
    await page.getByTestId("export-settings").click();
    const file = await download;
    expect(file.suggestedFilename()).toBe("settings.json");

    await page.getByTestId("import-settings").setInputFiles({
      name: "settings.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ settings_version: 1, viewport: {} })),
    });
    await expect(page.getByRole("alert")).toContainText("File non valido");
  });

  test("screenshot del guscio per la verifica visiva", async ({ page }, testInfo) => {
    await page.route("**/api/health", (route) => route.abort());
    await page.goto("/");
    await expect(page.getByTestId("backend-status")).toHaveAttribute("data-state", "offline");
    await testInfo.attach("guscio", { body: await page.screenshot(), contentType: "image/png" });
  });
});
