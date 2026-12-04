import { describe, expect, it } from "vitest";
import {
  analyzeProject,
  effectiveTolerance,
  proposeBevelAxialPosition,
  spurPairGeometry,
} from "../src";
import { example, minimal, shaft, spur } from "./helpers";

const codes = (doc: unknown) => analyzeProject(doc).issues.map((i) => `${i.severity}:${i.code}`);

/** Coppia a→b con l'albero condotto all'interasse calcolato (scostato di `gap`). */
function spurDoc(z1: number, z2: number, x1: number, x2: number, gap = 0) {
  const doc = minimal();
  const a = spurPairGeometry({
    module: 1,
    pressureAngleDeg: 20,
    teeth: [z1, z2],
    profileShift: [x1, x2],
  });
  doc.shafts.push(shaft("b", { position: [0, a.centerDistance + gap, 0] }));
  const t = spur("g", "a", "b", z1, z2);
  t.profile_shift_driver = x1;
  t.profile_shift_driven = x2;
  doc.transmissions.push(t);
  return doc;
}

/** Come `spurDoc`, ma con gli alberi all'interasse di riferimento (la geometria può non esistere). */
function spurDoc2(z1: number, z2: number, x1: number, x2: number) {
  const doc = minimal();
  doc.shafts.push(shaft("b", { position: [0, (z1 + z2) / 2, 0] }));
  const t = spur("g", "a", "b", z1, z2);
  t.profile_shift_driver = x1;
  t.profile_shift_driven = x2;
  doc.transmissions.push(t);
  return doc;
}

describe("verifiche delle coppie cilindriche (schema_json.md §5.3)", () => {
  it("coppia corretta: nessun problema, anche con spostamenti", () => {
    expect(codes(spurDoc(20, 40, 0, 0))).toEqual([]);
    expect(codes(spurDoc(15, 30, 0.3, 0.1))).toEqual([]);
  });

  it("interasse diverso dalla distanza tra gli alberi", () => {
    expect(codes(spurDoc(20, 40, 0, 0, 0.02))).toEqual(["error:gear_center_distance_mismatch"]);
    expect(codes(spurDoc(20, 40, 0, 0, 0.005))).toEqual([]);
    const doc = example();
    const cam = doc.shafts[1];
    if (cam) cam.position = [0, 12, 41];
    expect(codes(doc)).toEqual(["error:gear_center_distance_mismatch"]);
  });

  it("sottotaglio: avviso", () => {
    expect(codes(spurDoc(12, 40, 0, 0))).toEqual(["warning:gear_undercut"]);
  });

  it("denti appuntiti e ricoprimento: errore sotto 1, avviso sotto 1,2", () => {
    // 8/40 con x = 1 / −0,8: la ruota motrice si appuntisce (sa < 0) ed ε ≈ 1,12.
    const g = spurPairGeometry({
      module: 1,
      pressureAngleDeg: 20,
      teeth: [8, 40],
      profileShift: [1, -0.8],
    });
    expect(g.gears[0].tipThickness).toBeLessThan(0);
    expect(g.contactRatio).toBeLessThan(1.2);
    expect(codes(spurDoc(8, 40, 1, -0.8))).toEqual([
      "error:gear_tip_pointed",
      "warning:gear_contact_ratio_low",
    ]);
    // 8/8 con x = 1,2: teste accorciate, non appuntite, ma ε ≈ 0,61.
    expect(codes(spurDoc(8, 8, 1.2, 1.2))).toEqual(["error:gear_contact_ratio_insufficient"]);
  });

  it("spostamenti così negativi che la coppia non ingrana: errore, nessuna eccezione", () => {
    const doc = minimal();
    doc.shafts.push(shaft("b", { position: [0, 20, 0] }));
    const t = spur("g", "a", "b", 20, 20);
    t.profile_shift_driver = -0.5;
    t.profile_shift_driven = -0.5;
    doc.transmissions.push(t);
    expect(codes(doc)).toEqual(["error:gear_profile_shift_invalid"]);
    // Somma nulla ma spostamenti estremi (raggi negativi), e piede ≤ 0 con testa positiva.
    expect(codes(spurDoc2(10, 40, -10, 10))).toEqual(["error:gear_profile_shift_invalid"]);
    expect(codes(spurDoc2(5, 40, -1.5, 1.5))).toEqual(["error:gear_profile_shift_invalid"]);
    expect(() =>
      spurPairGeometry({
        module: 1,
        pressureAngleDeg: 20,
        teeth: [20, 20],
        profileShift: [-0.5, -0.5],
      }),
    ).toThrow(RangeError);
  });
});

describe("verifiche della coppia conica", () => {
  const bevelDoc = (axialPosition: number, faceWidth = 4) => {
    const doc = minimal();
    doc.shafts.push(shaft("b", { axis: [0, 0, 1], span: [0, 30] }));
    doc.transmissions.push({
      id: "bev",
      kind: "bevel_pair_90",
      driver_shaft_id: "a",
      driven_shaft_id: "b",
      axial_position: axialPosition,
      module: 1,
      pressure_angle_deg: 20,
      face_width: faceWidth,
      teeth_driver: 16,
      teeth_driven: 32,
    });
    return doc;
  };

  it("tallone della ruota motrice a m·z2/2 dal vertice", () => {
    expect(codes(bevelDoc(16))).toEqual([]);
    expect(codes(bevelDoc(-16))).toEqual([]);
    expect(codes(bevelDoc(10))).toEqual(["error:bevel_apex_mismatch"]);
  });

  it("proposta di axial_position: stesso lato del vertice, tallone a m·z2/2", () => {
    expect(proposeBevelAxialPosition(bevelDoc(10), "bev")).toBe(16);
    expect(proposeBevelAxialPosition(bevelDoc(-3), "bev")).toBe(-16);
    // Nel vertice: lato in cui l'albero motore (span −20…20) si estende di più → +.
    expect(proposeBevelAxialPosition(bevelDoc(0), "bev")).toBe(16);
    const proposed = bevelDoc(10);
    const t = proposed.transmissions[0] as { axial_position: number };
    t.axial_position = proposeBevelAxialPosition(proposed, "bev") as number;
    expect(codes(proposed)).toEqual([]);
    // Assi non incidenti o trasmissione non conica: nessuna proposta.
    const skew = bevelDoc(10);
    (skew.shafts[1] as { position: number[] }).position = [0, 5, 0];
    expect(proposeBevelAxialPosition(skew, "bev")).toBeNull();
    expect(proposeBevelAxialPosition(example(), "gear_main_to_cam")).toBeNull();
  });

  it("fascia troppo larga: avviso; oltre la generatrice: errore", () => {
    expect(codes(bevelDoc(16, 8))).toEqual(["warning:bevel_face_too_wide"]);
    expect(codes(bevelDoc(16, 20))).toEqual(["error:bevel_face_exceeds_cone"]);
  });
});

describe("tolleranze effettive (regola 8)", () => {
  it("override per target_id e joint_type, altrimenti globale", () => {
    const doc = example();
    expect(effectiveTolerance(doc, "gear_main_to_cam", "gear_backlash_circular", "gear_mesh")).toBe(
      0.18,
    );
    expect(
      effectiveTolerance(doc, "gear_main_to_cam", "gear_backlash_circular", "running_fit"),
    ).toBe(0.15);
    expect(effectiveTolerance(doc, "gear_main_to_cam", "running_clearance_radial")).toBe(0.2);
    expect(effectiveTolerance(doc, "cam_head", "press_fit_radial")).toBe(-0.05);
    expect(effectiveTolerance(doc, "other", "gear_backlash_circular")).toBe(0.15);
  });

  it("gioco circolare eccessivo: errore gear_backlash_invalid invece di eccezione in profilo", () => {
    const doc = example();
    doc.tolerances.overrides[0] = {
      target_id: "gear_main_to_cam",
      joint_type: "gear_mesh",
      gear_backlash_circular: 10,
    };
    expect(codes(doc)).toContain("error:gear_backlash_invalid");
  });
});
