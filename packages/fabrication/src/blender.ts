/**
 * Costruttore del manifest per il bridge Blender unidirezionale (M8, D009, D017).
 *
 * Calcola in TypeScript puro (unica fonte di verità per cinematica, pose 3D e `params_hash`)
 * il `BlenderPackageManifest` che accompagna `automa.json` e le mesh `meshes/*.stl` nel
 * pacchetto `.zip` generato dal backend locale (`POST /api/export/blender-bundle`).
 *
 * Convenzioni:
 * - Unità: mm (1 unità Blender = 1 mm con `scale_length = 0.001`).
 * - Sistema di riferimento destro `(X, Y, Z)` con `+Z` verso l'alto (identico a Blender).
 * - Tutte le `parts[]` sono collocate tramite `partWorldFrame` (D017).
 */
import {
  add,
  bevelLayout,
  crankAngleDeg,
  cross,
  DEFAULT_LAYER_STEP_MM,
  dot,
  mechanismPlane,
  orthonormalBasisFromW,
  PLANAR_KINDS,
  type PlanarKind,
  type ProjectReport,
  partWorldFrame,
  type RigidFrame3D,
  resolveAttachFrame,
  scale,
  solvePlanar,
  spurPairPlane,
  sub,
  toNumber,
  unit,
  type V2,
  type V3,
} from "@da/core";
import { stableParamsHash } from "./fasteners";
import { buildFabricationIR } from "./ir";
import type { FabricationIR, FabricationPartIR } from "./types";

export const BLENDER_MANIFEST_VERSION = 1;

export type BlenderRole = "mechanical" | "shell" | "control";

export type BlenderControlKind =
  | "shaft_axis"
  | "ground_pivot"
  | "attach_frame"
  | "safe_zone"
  | "forbidden_zone"
  | "exit_port";

export interface BlenderDriverSpec {
  readonly kind: "shaft_rotation";
  readonly shaft_id: string;
  /** Rapporto esatto con segno rispetto all'albero principale (`rot = ratio * theta_deg`). */
  readonly ratio: number;
  /** Verso locale attorno all'asse `w` dell'oggetto (`+1` o `-1`). */
  readonly sense: 1 | -1;
}

export type BlenderProxySpec =
  | {
      readonly shape: "box";
      readonly size: readonly [number, number, number];
      readonly anchor: "center" | "min_corner";
    }
  | {
      readonly shape: "cylinder";
      readonly radius: number;
      readonly height: number;
      readonly anchor: "center" | "min_corner";
    }
  | {
      readonly shape: "plane";
      readonly size: readonly [number, number];
      readonly anchor: "center" | "min_corner";
    };

export interface BlenderObjectManifest {
  readonly automa_id: string;
  readonly label: string;
  readonly role: BlenderRole;
  readonly category: string;
  readonly params_hash: string;
  /** ID della parte in `FabricationIR` da cui generare la mesh STL (se presente). */
  readonly ir_part_id: string | null;
  /** Percorso relativo nello `.zip` (es. `meshes/gear_main_to_cam_driver.stl`), oppure `null` per proxy primitivi. */
  readonly mesh_file: string | null;
  /** Frame rigido 3D assemblato a `θ = 0` nello spazio mondo (mm). */
  readonly frame: RigidFrame3D;
  /** Offset locale applicato alla geometria STL/proxy rispetto all'origine del `frame` (mm). */
  readonly local_mesh_offset: V3;
  readonly proxy?: BlenderProxySpec;
  readonly blender?: {
    readonly split: boolean;
    readonly locked_manual_edits: boolean;
  };
  readonly attach_control_id?: string;
  readonly driver?: BlenderDriverSpec;
}

export interface BlenderControlManifest {
  readonly automa_id: string;
  readonly label: string;
  readonly role: "control";
  readonly control_kind: BlenderControlKind;
  readonly target_id: string;
  readonly params_hash: string;
  readonly frame: RigidFrame3D;
  readonly locked_by_default: true;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface BlenderTransmissionSummary {
  readonly id: string;
  readonly kind: "spur_pair" | "bevel_pair_90" | "rack_pinion";
  readonly driver_shaft_id: string;
  readonly driven_shaft_id: string | null;
  readonly teeth_driver: number;
  readonly teeth_driven: number | null;
  readonly ratio: number | null;
  readonly center_distance_mm: number | null;
  readonly params_hash: string;
}

export interface BlenderCollisionItem {
  readonly code: string;
  readonly target_id: string;
  readonly other_id: string | null;
  readonly theta_deg: number | null;
  readonly max_penetration_mm: number;
}

export interface BlenderCollisionSummary {
  readonly total: number;
  readonly shell_collisions: number;
  readonly items: readonly BlenderCollisionItem[];
}

export interface BlenderPackageManifest {
  readonly blender_manifest_version: typeof BLENDER_MANIFEST_VERSION;
  readonly schema_version: string;
  readonly ir_version: number;
  readonly project_name: string;
  readonly units: "mm";
  readonly machine_period_deg: number;
  readonly master_shaft_id: string;
  readonly objects: readonly BlenderObjectManifest[];
  readonly controls: readonly BlenderControlManifest[];
  readonly transmissions: readonly BlenderTransmissionSummary[];
  readonly collisions: BlenderCollisionSummary;
  readonly warnings: readonly string[];
}

const DEG2RAD = Math.PI / 180;
const round6 = (x: number): number => Math.round(x * 1e6) / 1e6;
const roundV3 = (v: V3): V3 => [round6(v[0]), round6(v[1]), round6(v[2])];

function roundFrame(f: RigidFrame3D): RigidFrame3D {
  return {
    origin: roundV3(f.origin),
    u: roundV3(f.u),
    v: roundV3(f.v),
    w: roundV3(f.w),
  };
}

function rotateFrameAroundW(f: RigidFrame3D, deg: number): RigidFrame3D {
  if (Math.abs(deg) < 1e-9) return f;
  const rad = deg * DEG2RAD;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const u = add(scale(f.u, c), scale(f.v, s));
  const v = cross(f.w, u);
  return { origin: f.origin, u, v, w: f.w };
}

function safeMeshFilename(id: string): string {
  const cleaned = id.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
  return `meshes/${cleaned || "part"}.stl`;
}

function planeFrameAt(
  plane: { origin: V3; u: V3; v: V3; axis: V3 },
  layerOffset: number,
  origin2D: V2,
  angleDeg: number,
  extraAxial = 0,
): RigidFrame3D {
  const rad = angleDeg * DEG2RAD;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const u = add(scale(plane.u, c), scale(plane.v, s));
  const w = plane.axis;
  const v = cross(w, u);
  const origin = add(
    add(plane.origin, scale(w, layerOffset + extraAxial)),
    add(scale(plane.u, origin2D[0]), scale(plane.v, origin2D[1])),
  );
  return roundFrame({ origin, u, v, w });
}

/**
 * Costruisce il `BlenderPackageManifest` completo a partire dal `ProjectReport` del core
 * e (opzionalmente) dall'`FabricationIR` già calcolato.
 */
export function buildBlenderManifest(
  report: ProjectReport,
  existingIr?: FabricationIR,
): BlenderPackageManifest {
  const ir = existingIr ?? buildFabricationIR(report);
  const doc = report.data;
  const graph = report.graph;

  if (!doc || !graph) {
    return {
      blender_manifest_version: BLENDER_MANIFEST_VERSION,
      schema_version: report.schemaVersion ?? "0.6.0",
      ir_version: ir.ir_version,
      project_name: ir.project_name,
      units: "mm",
      machine_period_deg: 360,
      master_shaft_id: "",
      objects: [],
      controls: [],
      transmissions: [],
      collisions: { total: 0, shell_collisions: 0, items: [] },
      warnings: [...ir.warnings, "Progetto non valido: impossibile generare il manifest Blender."],
    };
  }

  const irById = new Map<string, FabricationPartIR>(ir.parts.map((p) => [p.id, p]));
  const shaftsById = new Map(doc.shafts.map((s) => [s.id, s]));
  const objects: BlenderObjectManifest[] = [];
  const controls: BlenderControlManifest[] = [];
  const transmissions: BlenderTransmissionSummary[] = [];
  const warnings: string[] = [...ir.warnings];

  const shaftRatio = (shaftId: string): number => {
    const node = graph.shafts.get(shaftId);
    return node ? toNumber(node.ratio) : 0;
  };

  // 1. Oggetti di controllo delle zone del supporto (`safe_zone`, `forbidden_zones`, `exit_ports`)
  const sz = doc.mount.safe_zone;
  const szSize: V3 = [sz.max[0] - sz.min[0], sz.max[1] - sz.min[1], sz.max[2] - sz.min[2]];
  controls.push({
    automa_id: "ctrl_safe_zone",
    label: "Zona sicura (safe_zone)",
    role: "control",
    control_kind: "safe_zone",
    target_id: "mount",
    params_hash: stableParamsHash(sz),
    frame: roundFrame({
      origin: [
        (sz.min[0] + sz.max[0]) / 2,
        (sz.min[1] + sz.max[1]) / 2,
        (sz.min[2] + sz.max[2]) / 2,
      ],
      u: [1, 0, 0],
      v: [0, 1, 0],
      w: [0, 0, 1],
    }),
    locked_by_default: true,
    metadata: {
      shape: "box",
      size: roundV3(szSize),
      min: sz.min,
      max: sz.max,
    },
  });

  for (const fz of doc.mount.forbidden_zones) {
    const fzSize: V3 = [
      fz.box.max[0] - fz.box.min[0],
      fz.box.max[1] - fz.box.min[1],
      fz.box.max[2] - fz.box.min[2],
    ];
    controls.push({
      automa_id: `ctrl_forbidden_${fz.id}`,
      label: `Zona vietata ${fz.id}`,
      role: "control",
      control_kind: "forbidden_zone",
      target_id: fz.id,
      params_hash: stableParamsHash(fz),
      frame: roundFrame({
        origin: [
          (fz.box.min[0] + fz.box.max[0]) / 2,
          (fz.box.min[1] + fz.box.max[1]) / 2,
          (fz.box.min[2] + fz.box.max[2]) / 2,
        ],
        u: [1, 0, 0],
        v: [0, 1, 0],
        w: [0, 0, 1],
      }),
      locked_by_default: true,
      metadata: {
        shape: "box",
        size: roundV3(fzSize),
        min: fz.box.min,
        max: fz.box.max,
      },
    });
  }

  for (const ep of doc.mount.exit_ports) {
    const w = unit(ep.axis) ?? ([0, 0, 1] as V3);
    const basis = orthonormalBasisFromW(w);
    controls.push({
      automa_id: `ctrl_exit_port_${ep.id}`,
      label: `Apertura ${ep.id}`,
      role: "control",
      control_kind: "exit_port",
      target_id: ep.id,
      params_hash: stableParamsHash(ep),
      frame: roundFrame({ origin: ep.position, ...basis }),
      locked_by_default: true,
      metadata:
        ep.shape === "cylinder"
          ? { shape: "cylinder", radius: ep.radius, length: ep.length, mode: ep.mode }
          : { shape: "box", size: ep.size, mode: ep.mode },
    });
  }

  // 2. Alberi (`shafts`) + empty di controllo assi
  for (const s of doc.shafts) {
    const base = resolveAttachFrame(doc, graph, { shaft_id: s.id }, 0);
    if (!base) continue;
    const ratio = shaftRatio(s.id);
    const length = Math.max(1, s.span[1] - s.span[0]);
    const originMin = add(s.position, scale(base.w, s.span[0]));
    const frameAtStart = roundFrame({ origin: originMin, u: base.u, v: base.v, w: base.w });

    controls.push({
      automa_id: `ctrl_shaft_${s.id}`,
      label: `Asse albero ${s.id}`,
      role: "control",
      control_kind: "shaft_axis",
      target_id: s.id,
      params_hash: stableParamsHash({
        position: s.position,
        axis: s.axis,
        span: s.span,
        diameter: s.diameter,
        ratio,
      }),
      frame: roundFrame(base),
      locked_by_default: true,
      metadata: {
        position: s.position,
        axis: s.axis,
        span: s.span,
        diameter: s.diameter,
        material: s.material,
        ratio,
      },
    });

    const irShaft = irById.get(s.id);
    if (irShaft) {
      objects.push({
        automa_id: s.id,
        label: irShaft.label,
        role: "mechanical",
        category: "shaft",
        params_hash: irShaft.params_hash,
        ir_part_id: irShaft.id,
        mesh_file: safeMeshFilename(irShaft.id),
        frame: frameAtStart,
        local_mesh_offset: [0, 0, 0],
        driver: { kind: "shaft_rotation", shaft_id: s.id, ratio, sense: 1 },
      });
    } else {
      // Albero commerciale (tondino metallico/legno): proxy cilindrico in Blender
      objects.push({
        automa_id: s.id,
        label: `Albero ${s.id} (${s.material}, Ø${s.diameter} mm)`,
        role: "mechanical",
        category: "shaft",
        params_hash: stableParamsHash(s),
        ir_part_id: null,
        mesh_file: null,
        frame: frameAtStart,
        local_mesh_offset: [0, 0, round6(length / 2)],
        proxy: {
          shape: "cylinder",
          radius: s.diameter / 2,
          height: length,
          anchor: "center",
        },
        driver: { kind: "shaft_rotation", shaft_id: s.id, ratio, sense: 1 },
      });
    }
  }

  // 3. Trasmissioni (`spur_pair`, `bevel_pair_90`, `rack_pinion`)
  for (const t of doc.transmissions) {
    const driver = shaftsById.get(t.driver_shaft_id);
    if (!driver) continue;

    if (t.kind === "spur_pair") {
      const driven = shaftsById.get(t.driven_shaft_id);
      const geom = report.transmissions?.spur.get(t.id);
      const plane = driven ? spurPairPlane(t, driver, driven) : null;
      if (!driven || !geom || !plane) continue;

      const driverRatio = shaftRatio(driver.id);
      const drivenRatio = shaftRatio(driven.id);
      const rest2 = 180 + 180 / geom.gears[1].teeth;

      transmissions.push({
        id: t.id,
        kind: "spur_pair",
        driver_shaft_id: t.driver_shaft_id,
        driven_shaft_id: t.driven_shaft_id,
        teeth_driver: t.teeth_driver,
        teeth_driven: t.teeth_driven,
        ratio: round6(t.teeth_driver / t.teeth_driven),
        center_distance_mm: round6(geom.centerDistance),
        params_hash: stableParamsHash({
          t,
          centerDistance: round6(geom.centerDistance),
        }),
      });

      const baseFrame: RigidFrame3D = {
        origin: plane.origin,
        u: plane.u,
        v: plane.v,
        w: plane.axis,
      };
      const c2 = add(plane.origin, scale(plane.u, plane.shaftDistance));

      const irDriver = irById.get(`${t.id}_driver`);
      if (irDriver) {
        objects.push({
          automa_id: irDriver.id,
          label: irDriver.label,
          role: "mechanical",
          category: "gear",
          params_hash: irDriver.params_hash,
          ir_part_id: irDriver.id,
          mesh_file: safeMeshFilename(irDriver.id),
          frame: roundFrame(baseFrame),
          local_mesh_offset: [0, 0, round6(-t.face_width / 2)],
          driver: { kind: "shaft_rotation", shaft_id: driver.id, ratio: driverRatio, sense: 1 },
        });
      }

      const irDriven = irById.get(`${t.id}_driven`);
      if (irDriven) {
        objects.push({
          automa_id: irDriven.id,
          label: irDriven.label,
          role: "mechanical",
          category: "gear",
          params_hash: irDriven.params_hash,
          ir_part_id: irDriven.id,
          mesh_file: safeMeshFilename(irDriven.id),
          frame: roundFrame(rotateFrameAroundW({ ...baseFrame, origin: c2 }, rest2)),
          local_mesh_offset: [0, 0, round6(-t.face_width / 2)],
          driver: {
            kind: "shaft_rotation",
            shaft_id: driven.id,
            ratio: drivenRatio,
            sense: plane.drivenSense === -1 ? -1 : 1,
          },
        });
      }
      continue;
    }

    if (t.kind === "bevel_pair_90") {
      const driven = shaftsById.get(t.driven_shaft_id);
      const geom = report.transmissions?.bevel.get(t.id);
      const layout = driven ? bevelLayout(t, driver, driven) : null;
      const a1 = unit(driver.axis);
      const a2 = driven ? unit(driven.axis) : null;
      if (!driven || !geom || !layout?.ok || !a1 || !a2) continue;

      transmissions.push({
        id: t.id,
        kind: "bevel_pair_90",
        driver_shaft_id: t.driver_shaft_id,
        driven_shaft_id: t.driven_shaft_id,
        teeth_driver: t.teeth_driver,
        teeth_driven: t.teeth_driven,
        ratio: round6(t.teeth_driver / t.teeth_driven),
        center_distance_mm: null,
        params_hash: stableParamsHash({ t, coneDistance: round6(geom.coneDistance) }),
      });

      const apex = add(driver.position, scale(a1, layout.apexOnDriver));
      const driverFromApex = scale(a1, layout.driverSide);
      const drivenFromApex = scale(a2, layout.drivenSide);
      const [g1, g2] = geom.gears;

      const pushBevel = (
        irId: string,
        shaftId: string,
        fromApex: V3,
        heelDist: number,
        shaftSide: number,
      ) => {
        const irPart = irById.get(irId);
        if (!irPart) return;
        // Nel solido B-Rep conico (backend/app/cad/bevel.py), +Z punta dal tallone verso il vertice.
        const towardApex = scale(fromApex, -1);
        const basis = orthonormalBasisFromW(towardApex);
        const heelOrigin = add(apex, scale(fromApex, heelDist));
        objects.push({
          automa_id: irPart.id,
          label: irPart.label,
          role: "mechanical",
          category: "bevel_gear",
          params_hash: irPart.params_hash,
          ir_part_id: irPart.id,
          mesh_file: safeMeshFilename(irPart.id),
          frame: roundFrame({ origin: heelOrigin, ...basis }),
          local_mesh_offset: [0, 0, 0],
          driver: {
            kind: "shaft_rotation",
            shaft_id: shaftId,
            ratio: shaftRatio(shaftId),
            sense: shaftSide > 0 ? -1 : 1,
          },
        });
      };

      pushBevel(`${t.id}_driver`, driver.id, driverFromApex, g1.heelDistance, layout.driverSide);
      pushBevel(`${t.id}_driven`, driven.id, drivenFromApex, g2.heelDistance, layout.drivenSide);
      continue;
    }

    if (t.kind === "rack_pinion") {
      const geom = report.transmissions?.rack.get(t.id);
      const w = unit(driver.axis);
      const uRaw = unit(t.rack_direction);
      if (!geom || !w || !uRaw) continue;
      const u = unit(sub(uRaw, scale(w, dot(uRaw, w))));
      if (!u) continue;
      const v = cross(w, u);
      const p0 = add(driver.position, scale(w, t.axial_position));

      transmissions.push({
        id: t.id,
        kind: "rack_pinion",
        driver_shaft_id: t.driver_shaft_id,
        driven_shaft_id: null,
        teeth_driver: t.teeth_pinion,
        teeth_driven: null,
        ratio: null,
        center_distance_mm: null,
        params_hash: stableParamsHash(t),
      });

      const irPinion = irById.get(`${t.id}_pinion`);
      if (irPinion) {
        objects.push({
          automa_id: irPinion.id,
          label: irPinion.label,
          role: "mechanical",
          category: "gear",
          params_hash: irPinion.params_hash,
          ir_part_id: irPinion.id,
          mesh_file: safeMeshFilename(irPinion.id),
          frame: roundFrame({ origin: p0, u, v, w }),
          local_mesh_offset: [0, 0, round6(-t.face_width / 2)],
          driver: {
            kind: "shaft_rotation",
            shaft_id: driver.id,
            ratio: shaftRatio(driver.id),
            sense: 1,
          },
        });
      }

      const irRack = irById.get(`${t.id}_rack`);
      const rackFrame = resolveAttachFrame(
        doc,
        graph,
        { transmission_id: t.id, member: "rack" },
        0,
      );
      if (irRack && rackFrame) {
        objects.push({
          automa_id: irRack.id,
          label: irRack.label,
          role: "mechanical",
          category: "rack",
          params_hash: irRack.params_hash,
          ir_part_id: irRack.id,
          mesh_file: safeMeshFilename(irRack.id),
          frame: roundFrame(rackFrame),
          local_mesh_offset: [0, 0, round6(-t.face_width / 2)],
        });
      }
    }
  }

  // 4. Meccanismi attivi (camme, link planari, onde) + empty di controllo perni fissi
  for (const m of doc.mechanisms) {
    if (!m.enabled) continue;
    const plane = mechanismPlane(doc, m);
    const phi = crankAngleDeg(graph, m, 0);
    if (!plane || phi === null) continue;
    const layerOffset = (m.layer ?? 0) * DEFAULT_LAYER_STEP_MM;
    const ratio = shaftRatio(m.shaft_id);

    if (m.kind === "radial_cam") {
      const irCam = irById.get(m.id);
      if (irCam) {
        objects.push({
          automa_id: irCam.id,
          label: irCam.label,
          role: "mechanical",
          category: irCam.category,
          params_hash: irCam.params_hash,
          ir_part_id: irCam.id,
          mesh_file: safeMeshFilename(irCam.id),
          frame: planeFrameAt(plane, layerOffset, [0, 0], phi),
          local_mesh_offset: [0, 0, round6(-irCam.thickness_mm / 2)],
          driver: { kind: "shaft_rotation", shaft_id: m.shaft_id, ratio, sense: 1 },
        });
      }
      if (m.follower.motion === "oscillating") {
        controls.push({
          automa_id: `ctrl_pivot_${m.id}`,
          label: `Perno cedente ${m.id}`,
          role: "control",
          control_kind: "ground_pivot",
          target_id: m.id,
          params_hash: stableParamsHash({
            pivot: m.follower.pivot,
            arm_length: m.follower.arm_length,
            layer: m.layer ?? 0,
          }),
          frame: planeFrameAt(plane, layerOffset, m.follower.pivot, 0),
          locked_by_default: true,
          metadata: { pivot_2d: m.follower.pivot, arm_length: m.follower.arm_length },
        });
      }
      continue;
    }

    if ((PLANAR_KINDS as readonly string[]).includes(m.kind)) {
      const planar = m as Extract<typeof m, { kind: PlanarKind }>;
      const pose = solvePlanar(planar, phi);

      if (m.kind === "four_bar") {
        controls.push({
          automa_id: `ctrl_pivot_${m.id}`,
          label: `Perno fisso ${m.id}`,
          role: "control",
          control_kind: "ground_pivot",
          target_id: m.id,
          params_hash: stableParamsHash({
            ground_pivot: m.ground_pivot,
            layer: m.layer ?? 0,
          }),
          frame: planeFrameAt(plane, layerOffset, m.ground_pivot, 0),
          locked_by_default: true,
          metadata: { ground_pivot_2d: m.ground_pivot },
        });
      } else if (m.kind === "slotted_lever") {
        controls.push({
          automa_id: `ctrl_pivot_${m.id}`,
          label: `Fulcro leva ${m.id}`,
          role: "control",
          control_kind: "ground_pivot",
          target_id: m.id,
          params_hash: stableParamsHash({
            lever_pivot: m.lever_pivot,
            layer: m.layer ?? 0,
          }),
          frame: planeFrameAt(plane, layerOffset, m.lever_pivot, 0),
          locked_by_default: true,
          metadata: { lever_pivot_2d: m.lever_pivot },
        });
      }

      if (!pose.closed) continue;

      const pushLink = (irId: string, memberName: string, extraZ = 0, withShaftDriver = false) => {
        const irPart = irById.get(irId);
        const mem = pose.members[memberName];
        if (!irPart || !mem) return;
        objects.push({
          automa_id: irPart.id,
          label: irPart.label,
          role: "mechanical",
          category: irPart.category,
          params_hash: irPart.params_hash,
          ir_part_id: irPart.id,
          mesh_file: safeMeshFilename(irPart.id),
          frame: planeFrameAt(plane, layerOffset, mem.origin, mem.angleDeg, extraZ),
          local_mesh_offset: [0, 0, round6(-irPart.thickness_mm / 2)],
          ...(withShaftDriver
            ? {
                driver: {
                  kind: "shaft_rotation" as const,
                  shaft_id: m.shaft_id,
                  ratio,
                  sense: 1 as const,
                },
              }
            : {}),
        });
      };

      if (m.kind === "crank_direct") {
        pushLink(`${m.id}_crank`, "crank", 0, true);
      } else if (m.kind === "eccentric") {
        const irDisc = irById.get(`${m.id}_disc`);
        if (irDisc) {
          // Origine del pivot sull'asse dell'albero; il disco (foro a −e nell'IR) è spostato di +e.
          objects.push({
            automa_id: irDisc.id,
            label: irDisc.label,
            role: "mechanical",
            category: irDisc.category,
            params_hash: irDisc.params_hash,
            ir_part_id: irDisc.id,
            mesh_file: safeMeshFilename(irDisc.id),
            frame: planeFrameAt(plane, layerOffset, [0, 0], phi),
            local_mesh_offset: [round6(m.eccentricity), 0, round6(-irDisc.thickness_mm / 2)],
            driver: { kind: "shaft_rotation", shaft_id: m.shaft_id, ratio, sense: 1 },
          });
        }
      } else if (m.kind === "scotch_yoke") {
        pushLink(`${m.id}_crank`, "crank", 0, true);
        pushLink(`${m.id}_yoke`, "slider", DEFAULT_LAYER_STEP_MM);
      } else if (m.kind === "slider_crank") {
        pushLink(`${m.id}_crank`, "crank", 0, true);
        pushLink(`${m.id}_rod`, "rod", DEFAULT_LAYER_STEP_MM);
      } else if (m.kind === "slotted_lever") {
        pushLink(`${m.id}_crank`, "crank", 0, true);
        pushLink(`${m.id}_lever`, "lever", DEFAULT_LAYER_STEP_MM);
      } else if (m.kind === "four_bar") {
        pushLink(`${m.id}_crank`, "crank", 0, true);
        pushLink(`${m.id}_coupler`, "coupler", DEFAULT_LAYER_STEP_MM);
        pushLink(`${m.id}_rocker`, "rocker", 0);
      }
      continue;
    }

    if (m.kind === "multi_phase_wave") {
      // Stadio 0 come riferimento principale nell'albero degli oggetti meccanici (le copie condividono lo stesso STL)
      const stagePrefix = `${m.id}_stage_`;
      const stageParts = ir.parts.filter((p) => p.id.startsWith(stagePrefix));
      for (let segIdx = 0; segIdx < m.segment_count; segIdx++) {
        const segPhi = phi + segIdx * m.phase_step_deg;
        const extraAxial = segIdx * m.pitch;
        for (const sp of stageParts) {
          const suffix = sp.id.slice(stagePrefix.length);
          const eccOffset =
            m.stage.kind === "eccentric" && suffix === "disc" ? m.stage.eccentricity : 0;
          objects.push({
            automa_id: `${m.id}_seg${segIdx}_${suffix}`,
            label: `${sp.label} #${segIdx + 1}`,
            role: "mechanical",
            category: sp.category,
            params_hash: stableParamsHash({ base: sp.params_hash, segIdx, segPhi, extraAxial }),
            ir_part_id: sp.id,
            mesh_file: safeMeshFilename(sp.id),
            frame: planeFrameAt(plane, layerOffset, [0, 0], segPhi, extraAxial),
            local_mesh_offset: [round6(eccOffset), 0, round6(-sp.thickness_mm / 2)],
            ...(suffix === "crank" || suffix === "disc"
              ? {
                  driver: {
                    kind: "shaft_rotation" as const,
                    shaft_id: m.shaft_id,
                    ratio,
                    sense: 1 as const,
                  },
                }
              : {}),
          });
        }
      }
    }
  }

  // 5. Parti proxy / decorative (`parts[]`, collocate via `partWorldFrame` — D017)
  for (const p of doc.parts) {
    const attachFrame = resolveAttachFrame(doc, graph, p.attach, 0);
    const worldFrame = partWorldFrame(doc, graph, p, 0);
    if (!attachFrame || !worldFrame) {
      warnings.push(
        `Parte "${p.id}": frame 3D non risolvibile a θ = 0, esclusa dal manifest Blender.`,
      );
      continue;
    }

    const attachCtrlId = `ctrl_attach_${p.id}`;
    controls.push({
      automa_id: attachCtrlId,
      label: `Attacco ${p.id}`,
      role: "control",
      control_kind: "attach_frame",
      target_id: p.id,
      params_hash: stableParamsHash({ attach: p.attach, frame: roundFrame(attachFrame) }),
      frame: roundFrame(attachFrame),
      locked_by_default: true,
      metadata: {
        attach: p.attach,
        placement: p.placement,
        joint_type: p.joint_type,
      },
    });

    const irPart = irById.get(p.id);
    const isShell =
      p.placement === "mount" || p.blender.split || p.fabrication.exports.includes("blender");

    let localOffset: V3 = [0, 0, 0];
    let proxy: BlenderProxySpec;
    if (p.proxy.shape === "box") {
      const [sx, sy, szDim] = p.proxy.size;
      proxy = { shape: "box", size: p.proxy.size, anchor: p.proxy.anchor };
      localOffset =
        p.proxy.anchor === "min_corner"
          ? [round6(sx / 2), round6(sy / 2), 0]
          : [0, 0, round6(-szDim / 2)];
    } else if (p.proxy.shape === "cylinder") {
      proxy = {
        shape: "cylinder",
        radius: p.proxy.radius,
        height: p.proxy.height,
        anchor: p.proxy.anchor,
      };
      localOffset =
        p.proxy.anchor === "min_corner" ? [0, 0, 0] : [0, 0, round6(-p.proxy.height / 2)];
    } else {
      proxy = { shape: "plane", size: p.proxy.size, anchor: p.proxy.anchor };
      localOffset =
        p.proxy.anchor === "min_corner"
          ? [round6(p.proxy.size[0] / 2), round6(p.proxy.size[1] / 2), 0]
          : [0, 0, -1];
    }

    objects.push({
      automa_id: p.id,
      label: irPart?.label ?? `Parte ${p.id}`,
      role: isShell ? "shell" : "mechanical",
      category: "part",
      params_hash: irPart?.params_hash ?? stableParamsHash(p),
      ir_part_id: irPart ? irPart.id : null,
      mesh_file: irPart ? safeMeshFilename(irPart.id) : null,
      frame: roundFrame(worldFrame),
      local_mesh_offset: irPart
        ? localOffset
        : p.proxy.anchor === "min_corner" && p.proxy.shape === "box"
          ? [round6(p.proxy.size[0] / 2), round6(p.proxy.size[1] / 2), round6(p.proxy.size[2] / 2)]
          : [0, 0, 0],
      proxy,
      blender: {
        split: p.blender.split,
        locked_manual_edits: p.blender.locked_manual_edits,
      },
      attach_control_id: attachCtrlId,
    });
  }

  // 6. Riepilogo collisioni M4 (per rilevare nuove collisioni con il guscio alla reimportazione)
  const rawEvents = report.derived?.collisions?.events ?? [];
  const collisionItems: BlenderCollisionItem[] = rawEvents.map((ev) => ({
    code: ev.code,
    target_id: ev.target_id,
    other_id: ev.other_id,
    theta_deg: ev.theta_deg,
    max_penetration_mm: round6(ev.max_penetration_mm),
  }));
  const shellCodes = new Set(["mount_collision", "exit_port_violation", "safe_zone_violation"]);
  const shellCollisions = collisionItems.filter((c) => shellCodes.has(c.code)).length;

  return {
    blender_manifest_version: BLENDER_MANIFEST_VERSION,
    schema_version: doc.schema_version,
    ir_version: ir.ir_version,
    project_name: doc.meta.name,
    units: "mm",
    machine_period_deg: graph.machinePeriodDeg ?? 360,
    master_shaft_id: doc.timeline.master_shaft_id,
    objects,
    controls,
    transmissions,
    collisions: {
      total: collisionItems.length,
      shell_collisions: shellCollisions,
      items: collisionItems,
    },
    warnings,
  };
}
