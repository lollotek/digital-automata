import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

const PATCH_FIXTURE = resolve(
  import.meta.dirname,
  "../../../fixtures/pedestal_head_and_leg_patch.json",
);

test.describe("M9: importazione e revisione patch Blender (automa.patch.json)", () => {
  test("importa una proposta, consente selezione parziale, applica con undo atomico", async ({
    page,
  }) => {
    await page.goto("/");
    await page.getByTestId("open-example").click();
    await expect(page.getByTestId("validity")).toHaveAttribute("data-valid", "true");

    // Prima dell'applicazione: `part_head` è presente, `part_crest` no
    await expect(page.getByText("part_head")).toBeVisible();
    await expect(page.getByText("part_crest")).toBeHidden();

    // Apri il dialog Importa patch
    await page.getByTestId("open-patch-review").click();
    await expect(page.getByTestId("patch-review-dialog")).toBeVisible();

    // Carica il fixture patch via input file
    await page.getByTestId("patch-file-input").setInputFiles(PATCH_FIXTURE);
    await expect(page.getByTestId("patch-impact-summary")).toContainText("Schema: valido");
    await expect(page.getByTestId("patch-impact-summary")).toContainText("Applicate: 4 / 4");

    // Deseleziona una singola operazione (`op_head_offset`) e verifica ricalcolo live
    await page.getByTestId("patch-check-op_head_offset").uncheck();
    await expect(page.getByTestId("patch-impact-summary")).toContainText("Applicate: 3 / 4");
    await expect(page.getByTestId("patch-apply")).toContainText("Applica selezionate (3)");

    // Applica le 3 operazioni selezionate
    await page.getByTestId("patch-apply").click();
    await expect(page.getByTestId("patch-review-dialog")).toBeHidden();

    // La nuova parte `part_crest` appare nell'albero e il progetto resta valido
    await expect(page.getByText("part_crest")).toBeVisible();
    await expect(page.getByTestId("validity")).toHaveAttribute("data-valid", "true");

    // Un singolo Undo (`Ctrl+Z` / pulsante undo) ripristina l'intero stato precedente
    await page.getByTestId("undo").click();
    await expect(page.getByText("part_crest")).toBeHidden();
  });
});
