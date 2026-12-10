import { expect, test } from "@playwright/test";

test.describe("M6: sintesi semplificata motion-first nella PWA", () => {
  test("propone camma e 4-bar dai moti dell'esempio, inserisce nuovi meccanismi con undo atomico e sintetizza traiettoria 2D", async ({
    page,
  }) => {
    await page.goto("/");
    await page.getByTestId("open-example").click();
    await expect(page.getByTestId("validity")).toHaveAttribute("data-valid", "true");

    // 1. Apri Sintesi dal bottone in barra superiore e ispeziona `head_lift` → camma radiale
    await page.getByTestId("open-synthesis").click();
    await expect(page.getByTestId("synthesis-dialog")).toBeVisible();

    await page.getByTestId("synthesis-source").click();
    await page.getByTestId("synthesis-source-head_lift").click();
    await expect(page.getByTestId("candidate-radial_cam")).toBeVisible();

    // 2. Passa a `leg_swing` → 4-bar e glifo oscillante
    await page.getByTestId("synthesis-source").click();
    await page.getByTestId("synthesis-source-leg_swing").click();
    await expect(page.getByTestId("candidate-four_bar")).toBeVisible();
    await expect(page.getByTestId("candidate-slotted_lever")).toBeVisible();

    // 3. Nuovo moto `translate` → inserisci `scotch_yoke` nel progetto e verifica undo atomico
    await page.getByTestId("synthesis-source").click();
    await page.getByRole("option", { name: "Nuovo moto…" }).click();
    await page.getByTestId("synthesis-kind").click();
    await page.getByRole("option", { name: "Traslazione" }).click();
    await page.getByTestId("synthesis-amplitude").fill("14");
    await expect(page.getByTestId("candidate-scotch_yoke")).toBeVisible();
    await page.getByTestId("candidate-scotch_yoke").click();
    await page.getByTestId("synthesis-apply").click();

    await expect(page.getByTestId("synthesis-dialog")).not.toBeVisible();
    // Il meccanismo appena inserito è il 4° (indice 3) in `pedestal_head_and_leg`
    await expect(page.getByTestId("tree-mechanisms-3")).toBeVisible();

    // Un solo Ctrl+Z annulla l'inserimento
    await page.getByTestId("undo").click();
    await expect(page.getByTestId("tree-mechanisms-3")).not.toBeVisible();

    // 4. Traiettoria 2D (`path`) → preset passo camminata → 4-bar proposto e inserito
    await page.getByTestId("open-synthesis").click();
    await page.getByTestId("synthesis-kind").click();
    await page.getByRole("option", { name: "Traiettoria 2D" }).click();
    await page.getByTestId("path-preset-walk").click();
    await expect(page.getByTestId("candidate-four_bar").first()).toBeVisible();
    await page.getByTestId("synthesis-apply").click();
    await expect(page.getByTestId("tree-mechanisms-3")).toBeVisible();
  });
});
