import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { analyzeProject } from "@da/core";
import { Automa, CamFollower, Mechanism, Motion, Part, Transmission } from "@da/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { formatNumber, parseNumberText } from "../lib/number";
import { EXAMPLE_PROJECTS } from "./examples";
import { parseProjectText, serializeProject, suggestedFileName } from "./io";
import { formatPath, getIn, insertAfter, parsePath, removeAt, setIn } from "./paths";
import {
  defaultFor,
  fits,
  matchUnion,
  numberInfo,
  numberInRange,
  type Schema,
  sectionItemSchema,
  shapeOf,
  switchVariant,
  unionOptions,
} from "./schemaForm";
import { isDirty, uniqueId, useProject } from "./store";

const fixture = readFileSync(
  fileURLToPath(new URL("../../../../fixtures/pedestal_head_and_leg.automa.json", import.meta.url)),
  "utf8",
);
const open = () => {
  const r = parseProjectText(fixture);
  if (!r.ok) throw new Error(r.error);
  return r.doc;
};

describe("apri e salva (identità semantica)", () => {
  it("il fixture riletto dopo il salvataggio dà lo stesso documento", () => {
    const doc = open();
    const saved = serializeProject(doc);
    expect(JSON.parse(saved)).toEqual(JSON.parse(fixture));
    // Secondo giro: il testo non cambia più.
    const again = parseProjectText(saved);
    expect(again.ok && serializeProject(again.doc)).toBe(saved);
    expect(saved.endsWith("}\n")).toBe(true);
  });

  it("errori di lettura espliciti", () => {
    expect(parseProjectText("{")).toMatchObject({
      ok: false,
      error: expect.stringMatching(/JSON non valido/),
    });
    expect(parseProjectText("[]")).toMatchObject({ ok: false });
    expect(parseProjectText('{"schema_version":"0.1.0"}')).toMatchObject({
      ok: false,
      error: expect.stringMatching(/non supportata/),
    });
  });

  it("un documento non valido si apre lo stesso, per correggerlo", () => {
    const r = parseProjectText('{"schema_version":"0.6.0","meta":{}}');
    expect(r.ok).toBe(true);
    const old = parseProjectText('{"schema_version":"0.5.0","meta":{}}');
    expect(old.ok && old.migratedFrom).toBe("0.5.0");
  });

  it("nome di file proposto da meta.name", () => {
    expect(suggestedFileName({ meta: { name: "Piedistallo: testa e gamba" } })).toBe(
      "piedistallo_testa_e_gamba.automa.json",
    );
    expect(suggestedFileName({})).toBe("progetto.automa.json");
  });
});

describe("percorsi", () => {
  it("parse e format sono inversi", () => {
    const p = parsePath("motions[0].keys[2].value");
    expect(p).toEqual(["motions", 0, "keys", 2, "value"]);
    expect(formatPath(p)).toBe("motions[0].keys[2].value");
  });

  it("aggiornamenti immutabili", () => {
    const doc = { a: [{ x: 1 }, { x: 2 }], b: { c: 3 } };
    const next = setIn(doc, ["a", 1, "x"], 5);
    expect(next.a[1]).toEqual({ x: 5 });
    expect(doc.a[1]).toEqual({ x: 2 });
    expect(next.b).toBe(doc.b);
    expect(setIn(doc, ["b", "c"], undefined)).toEqual({ a: doc.a, b: {} });
    expect(removeAt(doc, ["a", 0]).a).toEqual([{ x: 2 }]);
    expect(insertAfter(doc, ["a", 0], { x: 9 }).a).toEqual([{ x: 1 }, { x: 9 }, { x: 2 }]);
    expect(getIn(doc, ["a", 1, "x"])).toBe(2);
    expect(getIn(doc, ["z", 1])).toBeUndefined();
  });
});

describe("form dallo schema", () => {
  it("valori iniziali validi per ogni variante di meccanismo, trasmissione, cedente, moto e parte", () => {
    for (const S of [Mechanism, Transmission, CamFollower] as const) {
      for (const o of unionOptions(S as unknown as Schema)) {
        expect(S.safeParse(defaultFor(o.schema)).success, o.label).toBe(true);
      }
    }
    expect(Motion.safeParse(defaultFor(Motion as unknown as Schema)).success).toBe(true);
    expect(Part.safeParse(defaultFor(Part as unknown as Schema)).success).toBe(true);
    expect(Automa.safeParse(defaultFor(Automa as unknown as Schema)).success).toBe(true);
  });

  it("intervalli numerici: positivi esclusivi, interi, limiti", () => {
    const fourBar = unionOptions(Mechanism as unknown as Schema).find(
      (o) => o.label === "four_bar",
    );
    const crank = numberInfo(shapeOf(fourBar?.schema as Schema).crank as Schema);
    expect(numberInRange(crank, 0)).toBe(false);
    expect(numberInRange(crank, 0.1)).toBe(true);
    const spur = unionOptions(Transmission as unknown as Schema).find(
      (o) => o.label === "spur_pair",
    );
    const teeth = numberInfo(shapeOf(spur?.schema as Schema).teeth_driver as Schema);
    expect(teeth).toMatchObject({ min: 5, int: true });
    expect(numberInRange(teeth, 12.5)).toBe(false);
    expect(numberInRange(teeth, 4)).toBe(false);
    const angle = numberInfo(shapeOf(spur?.schema as Schema).pressure_angle_deg as Schema);
    expect(numberInRange(angle, 46)).toBe(false);
  });

  it("cambio di variante: tiene solo i campi validi anche nella nuova", () => {
    const proxy = shapeOf(Part as unknown as Schema).proxy as Schema;
    const plane = unionOptions(proxy).find((o) => o.label === "plane")?.schema as Schema;
    const box = { shape: "box", size: [40, 36, 40], anchor: "min_corner", offset: [1, 2, 3] };
    const next = switchVariant(box, plane) as Record<string, unknown>;
    expect(next).toMatchObject({ shape: "plane", anchor: "min_corner", offset: [1, 2, 3] });
    expect((next.size as unknown[]).length).toBe(2);
    expect(Part.shape.proxy.safeParse(next).success).toBe(true);
  });

  it("riconosce la variante di un valore", () => {
    const mech = Mechanism as unknown as Schema;
    const doc = open();
    const labels = unionOptions(mech).map((o) => o.label);
    for (const m of doc.mechanisms as { kind: string }[]) {
      expect(labels[matchUnion(mech, m)]).toBe(m.kind);
    }
    const value = shapeOf(
      (shapeOf(Motion as unknown as Schema).keys as Schema)._zod.def.innerType._zod.def.element,
    ).value as Schema;
    expect(unionOptions(value)[matchUnion(value, 3)]?.label).toBe("valore");
    expect(unionOptions(value)[matchUnion(value, [1, 2])]?.label).toBe("punto");
  });
});

describe("campi numerici", () => {
  it("virgola o punto, niente testo parziale", () => {
    expect(parseNumberText("12,5")).toBe(12.5);
    expect(parseNumberText(" -3.25 ")).toBe(-3.25);
    expect(parseNumberText("1e3")).toBe(1000);
    for (const bad of ["", "-", "1.", "abc", "1,2,3", "Infinity"]) {
      expect(parseNumberText(bad), bad).toBe(bad === "1." ? 1 : null);
    }
    expect(formatNumber(0.1 + 0.2)).toBe("0.3");
  });
});

describe("store del progetto: modifiche, undo/redo, salvataggio", () => {
  beforeEach(() => useProject.getState().load(open(), { name: "a.automa.json", handle: null }));
  const state = () => useProject.getState();
  const history = () => useProject.temporal.getState();

  it("una modifica è un passo di undo; il caricamento azzera la cronologia", () => {
    expect(history().pastStates).toHaveLength(0);
    state().edit(["mechanisms", 1, "crank"], 35);
    expect(getIn(state().doc, ["mechanisms", 1, "crank"])).toBe(35);
    expect(isDirty(state().doc, state().savedText)).toBe(true);
    expect(analyzeProject(state().doc).issues.map((i) => i.code)).toContain("four_bar_not_closing");
    history().undo();
    expect(getIn(state().doc, ["mechanisms", 1, "crank"])).toBe(10);
    expect(isDirty(state().doc, state().savedText)).toBe(false);
    history().redo();
    expect(getIn(state().doc, ["mechanisms", 1, "crank"])).toBe(35);
  });

  it("valore identico: nessun passo di undo", () => {
    state().edit(["mechanisms", 1, "crank"], 10);
    expect(history().pastStates).toHaveLength(0);
  });

  it("duplica con id nuovo ed elimina spostando la selezione", () => {
    state().duplicateItem(["mechanisms", 1]);
    const mechs = state().doc?.mechanisms as { id: string }[];
    expect(mechs.map((m) => m.id)).toEqual(["cam_head", "leg_4bar", "leg_4bar_2", "tail_wave"]);
    expect(state().selection).toEqual(["mechanisms", 2]);
    state().removeItem(["mechanisms", 2]);
    expect(getIn(state().doc, ["mechanisms"])).toHaveLength(3);
    expect(state().selection).toEqual(["mechanisms", 2]);
    expect(uniqueId("a_2", new Set(["a_2", "a_3"]))).toBe("a_4");
    expect(uniqueId("nuovo", new Set(["altro"]))).toBe("nuovo");
  });

  it("aggiunge un elemento valido in ogni elenco, anche vuoto, e lo seleziona", () => {
    for (const section of [
      "drives",
      "shafts",
      "transmissions",
      "mechanisms",
      "motions",
      "parts",
      "calibration_tests",
    ]) {
      const before = (getIn(state().doc, [section]) as unknown[]).length;
      state().addItem(section);
      const list = state().doc?.[section] as { id: string }[];
      expect(list).toHaveLength(before + 1);
      const item = list[before];
      expect(
        sectionItemSchema(section) && fits(sectionItemSchema(section) as Schema, item),
        section,
      ).toBe(true);
      expect(new Set(list.map((x) => x.id)).size, section).toBe(list.length);
      expect(state().selection).toEqual([section, before]);
    }
    const mech = (getIn(state().doc, ["mechanisms"]) as Record<string, unknown>[]).at(-1);
    expect(mech).toMatchObject({ id: "mechanism", shaft_id: "shaft_main" });
    const motion = (getIn(state().doc, ["motions"]) as Record<string, unknown>[]).at(-1);
    expect(motion?.target).toEqual({ mechanism_id: "cam_head", member: "follower" });
    const ids = analyzeProject(state().doc).issues.filter((i) => i.code === "duplicate_id");
    expect(ids).toEqual([]);
  });

  it("eliminando un elemento la selezione resta sullo stesso oggetto", () => {
    state().select(["mechanisms", 2]);
    state().removeItem(["mechanisms", 0]);
    expect(state().selection).toEqual(["mechanisms", 1]);
    state().select(["shafts", 1]);
    state().removeItem(["mechanisms", 0]);
    expect(state().selection).toEqual(["shafts", 1]);
  });

  it("dopo il salvataggio il progetto non è più modificato", () => {
    state().edit(["meta", "name"], "Altro");
    state().markSaved({ name: "b.automa.json", handle: null });
    expect(isDirty(state().doc, state().savedText)).toBe(false);
    expect(state().file?.name).toBe("b.automa.json");
  });

  it("tutti i progetti nel catalogo Esempi si aprono senza errori né avvisi", () => {
    expect(EXAMPLE_PROJECTS).toHaveLength(7);
    for (const ex of EXAMPLE_PROJECTS) {
      const parsed = parseProjectText(ex.raw);
      expect(parsed.ok, ex.id).toBe(true);
      if (parsed.ok) {
        const report = analyzeProject(parsed.doc);
        expect(report.valid, ex.id).toBe(true);
        expect(report.issues, ex.id).toEqual([]);
      }
    }
  });

  it("cambiare un meccanismo in radial_cam genera default non degeneri", () => {
    const mech = Mechanism as unknown as Schema;
    const rc = unionOptions(mech).find((o) => o.label === "radial_cam");
    expect(rc).toBeDefined();
    if (!rc) return;
    const switched = switchVariant(
      { id: "m1", kind: "crank_direct", shaft_id: "shaft_main", u_axis: [0, 1, 0] },
      rc.schema,
    ) as { base_radius: number; follower: { direction?: number[] }; phases: { to_deg: number }[] };
    expect(switched.base_radius).toBeGreaterThan(1);
    expect(switched.follower.direction).toEqual([0, 1]);
    expect(switched.phases[0]?.to_deg).toBe(360);
  });
});
