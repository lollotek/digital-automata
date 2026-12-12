/**
 * Costruttore dell'IR di fabbricazione (`FabricationIR`, docs/architecture.md §5, D008).
 *
 * Tutti i profili 2D di ingranaggi, cremagliere e camme vengono esclusivamente dal core
 * (`@da/core`) con le tolleranze effettive applicate; le parti usano `partWorldFrame` (D017).
 */
import {
  type BevelPairGeometry,
  bevelHeelProfile3D,
  camPositiveTrack2D,
  camProfile2D,
  crankWebThicknessMm,
  effectiveTolerance,
  type ProjectReport,
  partWorldFrame,
  rackProfile2D,
  rackProfileCenterU,
  spurGearProfile,
  toNumber,
} from "@da/core";
import { buildCalibrationTestIR } from "./calibration";
import {
  activeDFlatDepth,
  calibratedBore2D,
  circleContour2D,
  linkContour2D,
  orientContour2D,
  rectContour2D,
  slotContour2D,
  stableParamsHash,
  translateContour2D,
} from "./fasteners";
import { buildDrillingTemplatesIR, buildMountPanelsIR, bushingSpec } from "./panels";
import {
  type BevelGearParamsIR,
  type CrankshaftParamsIR,
  type FabricationIR,
  type FabricationPartIR,
  IR_VERSION,
  type OperationIR,
  type V2,
} from "./types";

/** Arrotonda a 1e-6 mm: IR compatto e stabile tra piattaforme. */
const round6 = (x: number): number => Math.round(x * 1e6) / 1e6;

export interface BevelGearParamsInput {
  pressureAngleDeg: number;
  /** Gioco circolare effettivo della coppia (mm): metà per ciascuna ruota. */
  backlash: number;
  /** Diametro del foro calibrato (mm). */
  boreDiameter: number;
  dFlatDepth?: number | null;
}

/**
 * Parametri IR di una ruota conica (`bevel_params`) per il backend M7, con il contorno
 * dei denti al tallone calcolato dal core (`bevelHeelProfile3D`, D008).
 * Lancia `RangeError` se il profilo del dente non esiste (gioco eccessivo, dente appuntito).
 */
export function bevelGearParamsIR(
  geom: BevelPairGeometry,
  index: 0 | 1,
  input: BevelGearParamsInput,
): BevelGearParamsIR {
  const g = geom.gears[index];
  const mate = geom.gears[1 - index] as BevelPairGeometry["gears"][0];
  const heel = bevelHeelProfile3D(geom, index, { backlash: input.backlash / 2 });
  return {
    module: geom.module,
    teeth: g.teeth,
    mating_teeth: mate.teeth,
    pressure_angle_deg: input.pressureAngleDeg,
    pitch_angle_deg: g.pitchAngleDeg,
    cone_distance_mm: geom.coneDistance,
    heel_distance_mm: g.heelDistance,
    tip_radius_mm: g.tipRadius,
    face_width_mm: geom.faceWidth,
    backlash_circular_mm: input.backlash,
    bore_diameter_mm: input.boreDiameter,
    d_flat_depth_mm: input.dFlatDepth ?? null,
    heel_profile_mm: heel.map(([x, y, z]) => [round6(x), round6(y), round6(z)] as const),
  };
}

const DEFAULT_CAM_THICKNESS_MM = 5.0;
const DEFAULT_LINK_THICKNESS_MM = 4.0;
const DEFAULT_LINK_WIDTH_MM = 8.0;
const DEFAULT_PIN_DIAMETER_MM = 3.0;
/** Parete minima attorno alle asole dei membri (mm). */
const MIN_SLOT_WALL_MM = 2.5;
/** Extra-corsa per estremità delle asole rispetto alla corsa teorica del perno (mm). */
const SLOT_OVERTRAVEL_MM = 0.5;

/**
 * Costruisce l'IR completo di fabbricazione a partire da un `ProjectReport` del core.
 */
export function buildFabricationIR(report: ProjectReport): FabricationIR {
  const doc = report.data;
  const graph = report.graph;
  if (!doc || !graph) {
    return {
      ir_version: IR_VERSION,
      project_name: "invalid",
      schema_version: report.schemaVersion ?? "0.6.0",
      parts: [],
      warnings: ["Il progetto non rispetta lo schema o il grafo cinematico non è valido."],
    };
  }

  const parts: FabricationPartIR[] = [];
  const warnings: string[] = [];
  const shaftsById = new Map(doc.shafts.map((s) => [s.id, s]));

  // 1. Trasmissioni: `spur_pair`, `bevel_pair_90` (parametri IR per M7), `rack_pinion`
  for (const t of doc.transmissions) {
    if (t.kind === "spur_pair") {
      const geom = report.transmissions?.spur.get(t.id);
      if (!geom) {
        warnings.push(`Trasmissione "${t.id}": geometria non calcolabile, esclusa dall'export.`);
        continue;
      }
      const backlash = effectiveTolerance(doc, t.id, "gear_backlash_circular", "gear_mesh");
      const shaftIds = [t.driver_shaft_id, t.driven_shaft_id] as const;
      const roles = ["driver", "driven"] as const;
      const labels = ["motrice", "condotta"] as const;

      for (let i = 0; i < 2; i++) {
        const gear = geom.gears[i];
        const shaft = shaftsById.get(shaftIds[i] as string);
        if (!gear || !shaft) continue;
        let profile: V2[];
        try {
          profile = orientContour2D(spurGearProfile(gear, { backlash: backlash / 2 }), true);
        } catch (e) {
          warnings.push(
            `Ruota ${labels[i]} "${t.id}": profilo non generabile (${e instanceof Error ? e.message : String(e)}).`,
          );
          continue;
        }
        const fitClearance = effectiveTolerance(doc, t.id, "press_fit_radial", "press_fit");
        const dFlat = activeDFlatDepth(doc, shaft.id, t.axial_position);
        const bore = calibratedBore2D(shaft.diameter, fitClearance, dFlat);
        const boreRadius = Math.max(0.5, shaft.diameter / 2 + fitClearance);
        const operations: OperationIR[] = [{ kind: "extrude", depth_mm: t.face_width }];
        const hubRadius = Math.min(gear.rootRadius - 0.75, boreRadius + 3.0);
        const hubHeight = Math.round(Math.min(4.0, t.face_width * 0.6) * 100) / 100;
        if (
          gear.rootRadius - boreRadius >= 2.5 &&
          hubRadius > boreRadius + 1.2 &&
          hubHeight >= 1.0
        ) {
          operations.push({
            kind: "boss",
            outer: circleContour2D(hubRadius, 48, [0, 0], true),
            height_mm: hubHeight,
            from_z_mm: t.face_width,
          });
        }

        parts.push({
          id: `${t.id}_${roles[i]}`,
          label: `Ruota ${labels[i]} ${t.id} (z=${gear.teeth}, m=${t.module})`,
          category: "gear",
          process: "fdm",
          exports: ["stl", "svg", "dxf", "step"],
          params_hash: stableParamsHash({
            t,
            role: roles[i],
            backlash,
            fitClearance,
            dFlat,
            shaftDiam: shaft.diameter,
            hubRadius: operations.length > 1 ? hubRadius : 0,
            hubHeight: operations.length > 1 ? hubHeight : 0,
          }),
          thickness_mm: t.face_width,
          outer: profile,
          holes: [bore],
          operations,
        });
      }
      continue;
    }

    if (t.kind === "bevel_pair_90") {
      const geom = report.transmissions?.bevel.get(t.id);
      if (!geom) {
        warnings.push(`Coppia conica "${t.id}": geometria non calcolabile, esclusa dall'IR.`);
        continue;
      }
      const backlash = effectiveTolerance(doc, t.id, "gear_backlash_circular", "gear_mesh");
      const fitClearance = effectiveTolerance(doc, t.id, "press_fit_radial", "press_fit");
      const shaftIds = [t.driver_shaft_id, t.driven_shaft_id] as const;
      const roles = ["driver", "driven"] as const;
      const labels = ["motrice", "condotta"] as const;

      for (let i = 0; i < 2; i++) {
        const g = geom.gears[i];
        const shaft = shaftsById.get(shaftIds[i] as string);
        if (!g || !shaft) continue;
        const boreDiam = Math.max(1, shaft.diameter + 2 * fitClearance);
        const dFlat = activeDFlatDepth(doc, shaft.id, t.axial_position);
        let bevelParams: BevelGearParamsIR;
        try {
          bevelParams = bevelGearParamsIR(geom, i as 0 | 1, {
            pressureAngleDeg: t.pressure_angle_deg,
            backlash,
            boreDiameter: boreDiam,
            dFlatDepth: dFlat,
          });
        } catch (e) {
          warnings.push(
            `Conica ${labels[i]} "${t.id}": profilo dei denti non calcolabile (${(e as Error).message}), esclusa dall'IR.`,
          );
          continue;
        }
        const outer = circleContour2D(g.tipRadius, 48, [0, 0], true);
        const bore = calibratedBore2D(shaft.diameter, fitClearance, dFlat, 36);
        parts.push({
          id: `${t.id}_${roles[i]}`,
          label: `Conica ${labels[i]} ${t.id} (z=${g.teeth}, m=${t.module})`,
          category: "bevel_gear",
          process: "fdm",
          exports: ["step"],
          params_hash: stableParamsHash({ t, role: roles[i], backlash, boreDiam, dFlat }),
          thickness_mm: t.face_width,
          outer,
          holes: [bore],
          operations: [{ kind: "extrude", depth_mm: t.face_width }],
          bevel_params: bevelParams,
          note: "Solido 3D dentato conico generato dal backend locale (STEP / STL).",
        });
      }
      continue;
    }

    if (t.kind === "rack_pinion") {
      const geom = report.transmissions?.rack.get(t.id);
      const shaft = shaftsById.get(t.driver_shaft_id);
      if (!geom || !shaft) {
        warnings.push(`Cremagliera "${t.id}": geometria non calcolabile, esclusa dall'export.`);
        continue;
      }
      const backlash = effectiveTolerance(doc, t.id, "gear_backlash_circular", "gear_mesh");
      const fitClearance = effectiveTolerance(doc, t.id, "press_fit_radial", "press_fit");
      const dFlat = activeDFlatDepth(doc, shaft.id, t.axial_position);

      try {
        const pinionOuter = orientContour2D(
          spurGearProfile(geom.pinion, { backlash: backlash / 2 }),
          true,
        );
        const bore = calibratedBore2D(shaft.diameter, fitClearance, dFlat);
        const boreRadius = Math.max(0.5, shaft.diameter / 2 + fitClearance);
        const pinionOps: OperationIR[] = [{ kind: "extrude", depth_mm: t.face_width }];
        const hubRadius = Math.min(geom.pinion.rootRadius - 0.75, boreRadius + 3.0);
        const hubHeight = Math.round(Math.min(4.0, t.face_width * 0.6) * 100) / 100;
        if (
          geom.pinion.rootRadius - boreRadius >= 2.5 &&
          hubRadius > boreRadius + 1.2 &&
          hubHeight >= 1.0
        ) {
          pinionOps.push({
            kind: "boss",
            outer: circleContour2D(hubRadius, 48, [0, 0], true),
            height_mm: hubHeight,
            from_z_mm: t.face_width,
          });
        }
        parts.push({
          id: `${t.id}_pinion`,
          label: `Pignone ${t.id} (z=${t.teeth_pinion}, m=${t.module})`,
          category: "gear",
          process: "fdm",
          exports: ["stl", "svg", "dxf", "step"],
          params_hash: stableParamsHash({
            t,
            role: "pinion",
            backlash,
            fitClearance,
            dFlat,
            hubRadius: pinionOps.length > 1 ? hubRadius : 0,
            hubHeight: pinionOps.length > 1 ? hubHeight : 0,
          }),
          thickness_mm: t.face_width,
          outer: pinionOuter,
          holes: [bore],
          operations: pinionOps,
        });

        const driverNode = graph.shafts.get(t.driver_shaft_id);
        const period = graph.machinePeriodDeg ?? 360;
        const uCenter = driverNode
          ? rackProfileCenterU(
              t,
              driverNode.mode === "continuous"
                ? { mode: "continuous", ratio: toNumber(driverNode.ratio) }
                : {
                    mode: "oscillating",
                    rangeDeg: driverNode.rangeDeg,
                    angleAtZeroDeg: driverNode.angleAtZeroDeg,
                  },
              period,
            )
          : 0;
        const rackOuter = orientContour2D(
          rackProfile2D(geom, { backlash: backlash / 2, uCenter }),
          true,
        );
        parts.push({
          id: `${t.id}_rack`,
          label: `Cremagliera ${t.id} (L=${t.rack_length} mm)`,
          category: "rack",
          process: "fdm",
          exports: ["stl", "svg", "dxf", "step"],
          params_hash: stableParamsHash({ t, role: "rack", backlash, totalDisp: -2 * uCenter }),
          thickness_mm: t.face_width,
          outer: rackOuter,
          holes: [],
          operations: [{ kind: "extrude", depth_mm: t.face_width }],
        });
      } catch (e) {
        warnings.push(
          `Pignone-cremagliera "${t.id}": profilo non generabile (${e instanceof Error ? e.message : String(e)}).`,
        );
      }
    }
  }

  // 2. Meccanismi attivi: camme (`radial_cam`) e link fabbricabili (planari + `multi_phase_wave`)
  for (const m of doc.mechanisms) {
    if (!m.enabled) continue;
    const shaft = shaftsById.get(m.shaft_id);
    if (!shaft) continue;
    const fitClearance = effectiveTolerance(doc, m.id, "press_fit_radial", "press_fit");
    const runClearance = effectiveTolerance(doc, m.id, "running_clearance_radial", "running_fit");
    const dFlat = activeDFlatDepth(doc, shaft.id, m.axial_position);
    const shaftBore = calibratedBore2D(shaft.diameter, fitClearance, dFlat);
    const slideClear = effectiveTolerance(doc, m.id, "sliding_clearance_radial", "sliding_fit");
    const pinHole = (cx: number) =>
      circleContour2D(DEFAULT_PIN_DIAMETER_MM / 2 + runClearance, 28, [cx, 0], false);
    /** Asola per il perno di manovella lungo `+X` tra `x0` e `x1` (centri delle estremità). */
    const pinSlot = (x0: number, x1: number) =>
      slotContour2D(x0, x1, DEFAULT_PIN_DIAMETER_MM + 2 * slideClear);
    const slottedWidth = DEFAULT_PIN_DIAMETER_MM + 2 * slideClear + 2 * MIN_SLOT_WALL_MM;
    /** Foro sull'albero con centro spostato (dischi eccentrici), col piatto a D se presente. */
    const offsetShaftBore = (cx: number) =>
      translateContour2D(calibratedBore2D(shaft.diameter, fitClearance, dFlat), [cx, 0]);

    if (m.kind === "radial_cam") {
      if (m.follower.return === "positive") {
        try {
          const track = camPositiveTrack2D(m, { clearanceMm: slideClear, wallThicknessMm: 4.0 });
          const totalDepth = DEFAULT_CAM_THICKNESS_MM + 3.0;
          parts.push({
            id: m.id,
            label: `Camma a canale ${m.id} (positive)`,
            category: "cam_positive",
            process: "fdm",
            exports: ["stl", "svg", "dxf", "step"],
            params_hash: stableParamsHash({ m, fitClearance, slideClear, dFlat }),
            thickness_mm: totalDepth,
            outer: orientContour2D(track.outerDisk, true),
            holes: [shaftBore],
            operations: [
              { kind: "extrude", depth_mm: totalDepth },
              {
                kind: "pocket",
                outer: orientContour2D(track.outerTrack, true),
                inner: orientContour2D(track.innerTrack, true),
                depth_mm: DEFAULT_CAM_THICKNESS_MM,
                from_z_mm: totalDepth - DEFAULT_CAM_THICKNESS_MM,
              },
            ],
          });
        } catch (e) {
          warnings.push(
            `Camma "${m.id}": impossibile generare il canale positivo (${e instanceof Error ? e.message : String(e)}).`,
          );
        }
      } else {
        const profile = orientContour2D(camProfile2D(m, 180).profile, true);
        parts.push({
          id: m.id,
          label: `Camma ${m.id}`,
          category: "cam",
          process: "fdm",
          exports: ["stl", "svg", "dxf", "step"],
          params_hash: stableParamsHash({ m, fitClearance, dFlat }),
          thickness_mm: DEFAULT_CAM_THICKNESS_MM,
          outer: profile,
          holes: [shaftBore],
          operations: [{ kind: "extrude", depth_mm: DEFAULT_CAM_THICKNESS_MM }],
        });
      }
      continue;
    }

    const pushBar = (
      id: string,
      label: string,
      length: number,
      holes: V2[][],
      note?: string,
      minWidth = 0,
    ) => {
      const width = Math.max(DEFAULT_LINK_WIDTH_MM, shaft.diameter + 4, minWidth);
      parts.push({
        id,
        label,
        category: "link",
        process: "fdm",
        exports: ["stl", "svg", "dxf", "step"],
        params_hash: stableParamsHash({ id, length, width, holesCount: holes.length }),
        thickness_mm: DEFAULT_LINK_THICKNESS_MM,
        outer: linkContour2D(length, width),
        holes,
        operations: [{ kind: "extrude", depth_mm: DEFAULT_LINK_THICKNESS_MM }],
        ...(note ? { note } : {}),
      });
    };

    /**
     * Giogo del glifo di Scott: barra con asola perpendicolare alla guida, lunga la corsa
     * `2·r` più il perno, in cui scorre il perno di manovella. Le aste di guida sono
     * commerciali o parti dedicate.
     */
    const pushYoke = (id: string, label: string, crankRadius: number, note?: string) => {
      const half = crankRadius + SLOT_OVERTRAVEL_MM;
      pushBar(
        id,
        label,
        2 * half + 2 * (DEFAULT_PIN_DIAMETER_MM + MIN_SLOT_WALL_MM),
        [
          pinSlot(
            DEFAULT_PIN_DIAMETER_MM + MIN_SLOT_WALL_MM,
            DEFAULT_PIN_DIAMETER_MM + MIN_SLOT_WALL_MM + 2 * half,
          ),
        ],
        note,
        slottedWidth,
      );
    };

    if (m.kind === "crank_direct") {
      pushBar(`${m.id}_crank`, `Manovella ${m.id} (r=${m.radius} mm)`, m.radius, [
        shaftBore,
        pinHole(m.radius),
      ]);
    } else if (m.kind === "eccentric") {
      const eccBore = offsetShaftBore(-m.eccentricity);
      parts.push({
        id: `${m.id}_disc`,
        label: `Disco eccentrico ${m.id} (e=${m.eccentricity}, R=${m.collar_radius} mm)`,
        category: "link",
        process: "fdm",
        exports: ["stl", "svg", "dxf", "step"],
        params_hash: stableParamsHash({ m, fitClearance, dFlat }),
        thickness_mm: DEFAULT_LINK_THICKNESS_MM,
        outer: circleContour2D(m.collar_radius, 48, [0, 0], true),
        holes: [eccBore],
        operations: [{ kind: "extrude", depth_mm: DEFAULT_LINK_THICKNESS_MM }],
      });
    } else if (m.kind === "scotch_yoke") {
      pushBar(`${m.id}_crank`, `Manovella ${m.id} (r=${m.crank_radius} mm)`, m.crank_radius, [
        shaftBore,
        pinHole(m.crank_radius),
      ]);
      pushYoke(
        `${m.id}_yoke`,
        `Giogo asolato ${m.id} (corsa ${2 * m.crank_radius} mm)`,
        m.crank_radius,
      );
    } else if (m.kind === "slider_crank") {
      pushBar(`${m.id}_crank`, `Manovella ${m.id} (r=${m.crank} mm)`, m.crank, [
        shaftBore,
        pinHole(m.crank),
      ]);
      pushBar(`${m.id}_rod`, `Biella ${m.id} (L=${m.rod} mm)`, m.rod, [pinHole(0), pinHole(m.rod)]);
    } else if (m.kind === "slotted_lever") {
      pushBar(`${m.id}_crank`, `Manovella ${m.id} (r=${m.crank} mm)`, m.crank, [
        shaftBore,
        pinHole(m.crank),
      ]);
      // Il perno di manovella scorre nell'asola tra |pivot| − r e |pivot| + r dal fulcro della leva
      const pivotDist = Math.hypot(m.lever_pivot[0], m.lever_pivot[1]);
      const slotStart = Math.max(
        DEFAULT_PIN_DIAMETER_MM + MIN_SLOT_WALL_MM,
        pivotDist - m.crank - SLOT_OVERTRAVEL_MM,
      );
      const slotEnd = pivotDist + m.crank + SLOT_OVERTRAVEL_MM;
      if (slotEnd > m.lever_length) {
        warnings.push(
          `Leva asolata "${m.id}": l'asola (fino a ${slotEnd.toFixed(1)} mm dal fulcro) supera lever_length (${m.lever_length} mm); la leva è stata allungata.`,
        );
      }
      pushBar(
        `${m.id}_lever`,
        `Leva asolata ${m.id} (L=${m.lever_length} mm)`,
        Math.max(m.lever_length, slotEnd),
        [pinHole(0), pinSlot(slotStart, slotEnd)],
        undefined,
        slottedWidth,
      );
    } else if (m.kind === "four_bar") {
      pushBar(`${m.id}_crank`, `Manovella ${m.id} (L=${m.crank} mm)`, m.crank, [
        shaftBore,
        pinHole(m.crank),
      ]);
      pushBar(`${m.id}_coupler`, `Biella ${m.id} (L=${m.coupler} mm)`, m.coupler, [
        pinHole(0),
        pinHole(m.coupler),
      ]);
      pushBar(`${m.id}_rocker`, `Bilanciere ${m.id} (L=${m.rocker} mm)`, m.rocker, [
        pinHole(0),
        pinHole(m.rocker),
      ]);
    } else if (m.kind === "multi_phase_wave") {
      const qtyNote = `Pezzo tipo da fabbricare in ${m.segment_count} copie (stadi dell'onda).`;
      if (dFlat !== null) {
        warnings.push(
          `Onda "${m.id}": gli stadi sono montati sul piatto a D dell'albero "${shaft.id}", quindi copie identiche non possono avere lo sfasamento di ${m.phase_step_deg}° tra uno stadio e l'altro. Sposta l'onda fuori dallo span del d_shaft o usa un foro tondo.`,
        );
      }
      if (m.stage.kind === "eccentric") {
        const eccBore = offsetShaftBore(-m.stage.eccentricity);
        parts.push({
          id: `${m.id}_stage_disc`,
          label: `Disco onda ${m.id} (×${m.segment_count})`,
          category: "link",
          process: "fdm",
          exports: ["stl", "svg", "dxf", "step"],
          params_hash: stableParamsHash({ m, fitClearance, dFlat }),
          thickness_mm: DEFAULT_LINK_THICKNESS_MM,
          outer: circleContour2D(m.stage.collar_radius, 48, [0, 0], true),
          holes: [eccBore],
          operations: [{ kind: "extrude", depth_mm: DEFAULT_LINK_THICKNESS_MM }],
          note: qtyNote,
        });
      } else if (m.stage.kind === "scotch_yoke") {
        pushBar(
          `${m.id}_stage_crank`,
          `Manovella onda ${m.id} (×${m.segment_count})`,
          m.stage.crank_radius,
          [shaftBore, pinHole(m.stage.crank_radius)],
          qtyNote,
        );
        pushYoke(
          `${m.id}_stage_yoke`,
          `Giogo onda ${m.id} (×${m.segment_count})`,
          m.stage.crank_radius,
          qtyNote,
        );
      } else {
        pushBar(
          `${m.id}_stage_crank`,
          `Manovella onda ${m.id} (×${m.segment_count})`,
          m.stage.crank,
          [shaftBore, pinHole(m.stage.crank)],
          qtyNote,
        );
        pushBar(
          `${m.id}_stage_coupler`,
          `Biella onda ${m.id} (×${m.segment_count})`,
          m.stage.coupler,
          [pinHole(0), pinHole(m.stage.coupler)],
          qtyNote,
        );
        pushBar(
          `${m.id}_stage_rocker`,
          `Bilanciere onda ${m.id} (×${m.segment_count})`,
          m.stage.rocker,
          [pinHole(0), pinHole(m.stage.rocker)],
          qtyNote,
        );
      }
    }
  }

  // 3. Alberi stampati (`material: "printed"`) con `d_flat`, gole `circlip` ed eventuali `crank_throws`
  for (const s of doc.shafts) {
    const length = Math.max(1, s.span[1] - s.span[0]);
    const hasThrows = (s.crank_throws?.length ?? 0) > 0;
    if (s.material !== "printed") {
      if (hasThrows && s.crank_throws) {
        // Dima 2D di piegatura per albero a gomiti in filo metallico (`steel_rod` / `brass_rod`)
        const maxR = Math.max(...s.crank_throws.map((th) => th.radius));
        const plateH = Math.max(20, maxR + s.diameter * 3);
        const guideOuter = orientContour2D(
          rectContour2D(length + 12, plateH, [length / 2, plateH / 2 - s.diameter * 1.5]),
          true,
        );
        const guideHoles: V2[][] = s.crank_throws.flatMap((th) => {
          const z0 = th.axial_span[0] - s.span[0];
          const z1 = th.axial_span[1] - s.span[0];
          return [
            circleContour2D(1.5, 20, [z0, 0], false),
            circleContour2D(1.5, 20, [z0, th.radius], false),
            circleContour2D(1.5, 20, [z1, th.radius], false),
            circleContour2D(1.5, 20, [z1, 0], false),
          ];
        });
        parts.push({
          id: `${s.id}_bending_jig`,
          label: `Dima piegatura ${s.id} (${s.material}, ${s.crank_throws.length} gomiti)`,
          category: "template",
          process: "laser_panels",
          exports: ["svg", "dxf"],
          params_hash: stableParamsHash({ s }),
          thickness_mm: 3,
          outer: guideOuter,
          holes: guideHoles,
          operations: [{ kind: "extrude", depth_mm: 3 }],
          note: `Dima 2D per piegare tondino Ø${s.diameter} mm (${s.crank_throws.length} gomiti).`,
        });
      }
      continue;
    }
    const retainers = doc.fasteners.printable_retainers.filter((r) => r.target_shaft_id === s.id);
    const outer = circleContour2D(s.diameter / 2, 48, [0, 0], true);
    const operations: OperationIR[] = [{ kind: "extrude", depth_mm: length }];
    for (const r of retainers) {
      if (r.kind === "d_shaft") {
        operations.push({
          kind: "d_flat",
          flat_depth_mm: r.flat_depth,
          span_offset_mm: [
            Math.max(0, r.span[0] - s.span[0]),
            Math.min(length, r.span[1] - s.span[0]),
          ],
        });
      } else if (r.kind === "circlip") {
        operations.push({
          kind: "groove",
          axial_offset_mm: r.axial_position - s.span[0],
          width_mm: r.groove_width,
          depth_mm: r.groove_depth,
        });
      }
    }
    const crankParams: CrankshaftParamsIR | undefined =
      hasThrows && s.crank_throws
        ? {
            diameter_mm: s.diameter,
            length_mm: round6(length),
            throws: [...s.crank_throws]
              .sort((a, b) => a.axial_span[0] - b.axial_span[0])
              .map((th) => {
                const z0 = round6(th.axial_span[0] - s.span[0]);
                const z1 = round6(th.axial_span[1] - s.span[0]);
                return {
                  id: th.id,
                  span_offset_mm: [z0, z1] as const,
                  radius_mm: th.radius,
                  phase_deg: th.phase_deg,
                  pin_diameter_mm: th.pin_diameter ?? s.diameter,
                  web_thickness_mm: round6(crankWebThicknessMm(s.diameter, z1 - z0)),
                };
              }),
          }
        : undefined;
    parts.push({
      id: s.id,
      label: hasThrows
        ? `Albero a gomiti ${s.id} (Ø${s.diameter} × ${Math.round(length)} mm, ${s.crank_throws?.length} gomiti)`
        : `Albero stampato ${s.id} (Ø${s.diameter} × ${Math.round(length)} mm)`,
      category: "shaft",
      process: "fdm",
      exports: ["stl", "step"],
      params_hash: stableParamsHash({ s, retainers }),
      thickness_mm: length,
      outer,
      holes: [],
      operations,
      ...(crankParams ? { crank_params: crankParams } : {}),
    });
  }

  // 3b. Boccole di scorrimento calibrate per ogni albero del progetto: flangia di battuta
  // su z ∈ [0, flangeHeight], manicotto lungo quanto lo spessore della parete. Il foro in
  // parete (dime di foratura) usa le stesse quote via `bushingSpec`.
  for (const s of doc.shafts) {
    const b = bushingSpec(doc, s);
    const d = (r: number) => Math.round(r * 20) / 10;
    parts.push({
      id: `bushing_${s.id}`,
      label: `Boccola ${s.id} (Ø${d(b.boreRadius)} / Ø${d(b.outerRadius)} × ${b.sleeveLength} mm + flangia)`,
      category: "bushing",
      process: "fdm",
      exports: ["stl", "step"],
      params_hash: stableParamsHash({ shaftId: s.id, shaftDiam: s.diameter, ...b }),
      thickness_mm: b.totalLength,
      outer: circleContour2D(b.outerRadius, 48, [0, 0], true),
      holes: [circleContour2D(b.boreRadius, 48, [0, 0], false)],
      operations: [
        { kind: "extrude", depth_mm: b.totalLength },
        {
          kind: "boss",
          outer: circleContour2D(b.flangeRadius, 48, [0, 0], true),
          height_mm: b.flangeHeight,
          from_z_mm: 0,
        },
      ],
    });
  }

  // 4. Pannelli 2D del supporto (`mount.panels`) e dime di foratura 2D (`templates`)
  parts.push(...buildMountPanelsIR(doc));
  parts.push(...buildDrillingTemplatesIR(doc));

  // 5. Parti proxy non-mount (collocate via `partWorldFrame` — D017)
  for (const p of doc.parts) {
    if (p.placement === "mount") continue;
    const frame = partWorldFrame(doc, graph, p, 0) ?? undefined;
    let outer: V2[];
    let depth: number;
    if (p.proxy.shape === "box") {
      outer = rectContour2D(p.proxy.size[0], p.proxy.size[1], [0, 0], true);
      depth = p.proxy.size[2];
    } else if (p.proxy.shape === "cylinder") {
      outer = circleContour2D(p.proxy.radius, 48, [0, 0], true);
      depth = p.proxy.height;
    } else {
      outer = rectContour2D(p.proxy.size[0], p.proxy.size[1], [0, 0], true);
      depth = 2.0;
    }
    parts.push({
      id: p.id,
      label: `Parte ${p.id}`,
      category: "part",
      process: p.fabrication.process,
      exports: p.fabrication.exports,
      params_hash: stableParamsHash(p),
      thickness_mm: depth,
      outer,
      holes: [],
      operations: [{ kind: "extrude", depth_mm: depth }],
      frame,
    });
  }

  // 6. Provini di calibrazione (`calibration_tests`)
  for (const test of doc.calibration_tests) {
    parts.push(buildCalibrationTestIR(test));
  }

  return {
    ir_version: IR_VERSION,
    project_name: doc.meta.name,
    schema_version: doc.schema_version,
    parts,
    warnings,
  };
}
