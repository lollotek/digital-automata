/**
 * Costruttore dell'IR di fabbricazione (`FabricationIR`, docs/architecture.md §5, D008).
 *
 * Tutti i profili 2D di ingranaggi, cremagliere e camme vengono esclusivamente dal core
 * (`@da/core`) con le tolleranze effettive applicate; le parti usano `partWorldFrame` (D017).
 */
import {
  camPositiveTrack2D,
  camProfile2D,
  effectiveTolerance,
  type ProjectReport,
  partWorldFrame,
  rackDisplacement,
  rackProfile2D,
  spurGearProfile,
  toNumber,
} from "@da/core";
import { buildCalibrationTestIR } from "./calibration";
import {
  activeDFlatDepth,
  calibratedBore2D,
  circleContour2D,
  dProfileContour2D,
  orientContour2D,
  rectContour2D,
  stableParamsHash,
} from "./fasteners";
import { buildMountPanelsIR } from "./panels";
import {
  type FabricationIR,
  type FabricationPartIR,
  IR_VERSION,
  type OperationIR,
  type V2,
} from "./types";

const DEFAULT_CAM_THICKNESS_MM = 5.0;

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
    };
  }

  const parts: FabricationPartIR[] = [];
  const shaftsById = new Map(doc.shafts.map((s) => [s.id, s]));

  // 1. Ingranaggi cilindrici (`spur_pair`) e pignone-cremagliera (`rack_pinion`)
  for (const t of doc.transmissions) {
    if (t.kind === "spur_pair") {
      const geom = report.transmissions?.spur.get(t.id);
      if (!geom) continue;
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
        } catch {
          continue;
        }
        const fitClearance = effectiveTolerance(doc, t.id, "press_fit_radial", "press_fit");
        const dFlat = activeDFlatDepth(doc, shaft.id, t.axial_position);
        const bore = calibratedBore2D(shaft.diameter, fitClearance, dFlat);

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
          }),
          thickness_mm: t.face_width,
          outer: profile,
          holes: [bore],
          operations: [{ kind: "extrude", depth_mm: t.face_width }],
        });
      }
      continue;
    }

    if (t.kind === "rack_pinion") {
      const geom = report.transmissions?.rack.get(t.id);
      const shaft = shaftsById.get(t.driver_shaft_id);
      if (!geom || !shaft) continue;
      const backlash = effectiveTolerance(doc, t.id, "gear_backlash_circular", "gear_mesh");
      const fitClearance = effectiveTolerance(doc, t.id, "press_fit_radial", "press_fit");
      const dFlat = activeDFlatDepth(doc, shaft.id, t.axial_position);

      try {
        const pinionOuter = orientContour2D(
          spurGearProfile(geom.pinion, { backlash: backlash / 2 }),
          true,
        );
        const bore = calibratedBore2D(shaft.diameter, fitClearance, dFlat);
        parts.push({
          id: `${t.id}_pinion`,
          label: `Pignone ${t.id} (z=${t.teeth_pinion}, m=${t.module})`,
          category: "gear",
          process: "fdm",
          exports: ["stl", "svg", "dxf", "step"],
          params_hash: stableParamsHash({ t, role: "pinion", backlash, fitClearance, dFlat }),
          thickness_mm: t.face_width,
          outer: pinionOuter,
          holes: [bore],
          operations: [{ kind: "extrude", depth_mm: t.face_width }],
        });

        const driverNode = graph.shafts.get(t.driver_shaft_id);
        const driverRatio = driverNode ? toNumber(driverNode.ratio) : 0;
        const period = graph.machinePeriodDeg ?? 360;
        const totalDisp = driverNode ? rackDisplacement(t, driverRatio, period) : 0;
        const rackOuter = orientContour2D(
          rackProfile2D(geom, { backlash: backlash / 2, uCenter: -totalDisp / 2 }),
          true,
        );
        parts.push({
          id: `${t.id}_rack`,
          label: `Cremagliera ${t.id} (L=${t.rack_length} mm)`,
          category: "rack",
          process: "fdm",
          exports: ["stl", "svg", "dxf", "step"],
          params_hash: stableParamsHash({ t, role: "rack", backlash, totalDisp }),
          thickness_mm: t.face_width,
          outer: rackOuter,
          holes: [],
          operations: [{ kind: "extrude", depth_mm: t.face_width }],
        });
      } catch {
        // Profilo non generabile
      }
    }
  }

  // 2. Camme radiali (`radial_cam`, incluso doppio contorno a canale per `return: "positive"`)
  for (const m of doc.mechanisms) {
    if (!m.enabled || m.kind !== "radial_cam") continue;
    const shaft = shaftsById.get(m.shaft_id);
    if (!shaft) continue;
    const fitClearance = effectiveTolerance(doc, m.id, "press_fit_radial", "press_fit");
    const dFlat = activeDFlatDepth(doc, shaft.id, m.axial_position);
    const bore = calibratedBore2D(shaft.diameter, fitClearance, dFlat);

    if (m.follower.return === "positive") {
      const slideClear = effectiveTolerance(doc, m.id, "sliding_clearance_radial", "sliding_fit");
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
        holes: [bore],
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
        holes: [bore],
        operations: [{ kind: "extrude", depth_mm: DEFAULT_CAM_THICKNESS_MM }],
      });
    }
  }

  // 3. Alberi stampati (`material: "printed"`) con `d_shaft` e gole `circlip`
  for (const s of doc.shafts) {
    if (s.material !== "printed") continue;
    const length = Math.max(1, s.span[1] - s.span[0]);
    const retainers = doc.fasteners.printable_retainers.filter((r) => r.target_shaft_id === s.id);
    const dRetainer = retainers.find((r) => r.kind === "d_shaft");
    const outer = dRetainer
      ? dProfileContour2D(s.diameter / 2, dRetainer.flat_depth, 48, [0, 0], true)
      : circleContour2D(s.diameter / 2, 48, [0, 0], true);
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
    parts.push({
      id: s.id,
      label: `Albero stampato ${s.id} (Ø${s.diameter} × ${Math.round(length)} mm)`,
      category: "shaft",
      process: "fdm",
      exports: ["stl", "step"],
      params_hash: stableParamsHash({ s, retainers }),
      thickness_mm: length,
      outer,
      holes: [],
      operations,
    });
  }

  // 4. Pannelli 2D del supporto (`mount.panels`) con denti a incastro e fori `exit_ports`
  parts.push(...buildMountPanelsIR(doc));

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
  };
}
