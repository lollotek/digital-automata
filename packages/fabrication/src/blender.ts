/**
 * Costruttore del manifest per il bridge Blender bidirezionale (M8/M9/M10, D009, D017–D019).
 *
 * Calcola in TypeScript puro (unica fonte di verità per cinematica, pose 3D via `pose3d.ts`
 * e `params_hash`) il `BlenderPackageManifest` v2 che accompagna `automa.json` e le mesh
 * `meshes/*.stl` nel pacchetto `.zip` generato dal backend locale (`POST /api/export/blender-bundle`).
 *
 * Convenzioni:
 * - Unità: mm (1 unità Blender = 1 mm con `scale_length = 0.001`).
 * - Sistema di riferimento destro `(X, Y, Z)` con `+Z` verso l'alto (identico a Blender).
 * - Tutte le pose di alberi, trasmissioni, meccanismi e `parts[]` derivano da `pose3d.ts` (D017).
 * - Gli oggetti mobili non riducibili a una rotazione d'albero includono `animation` campionata:
 *   anche gli organi su alberi oscillanti (`driven_by`) e i meccanismi figli (`parent_attach`).
 */
import {
  bevelPairFramesAt,
  DEFAULT_LAYER_STEP_MM,
  frameToQuaternionWxyz,
  orthonormalBasisFromW,
  PLANAR_KINDS,
  type PlanarKind,
  type ProjectReport,
  partOrientedWorldFrame,
  planarMemberFramesAt,
  type RigidFrame3D,
  rackPinionFramesAt,
  radialCamFramesAt,
  resolveAttachFrame,
  shaftFrameAt,
  spurPairFramesAt,
  toNumber,
  unit,
  type V3,
  waveStageFramesAt,
} from "@da/core";
import { stableParamsHash } from "./fasteners";
import { buildFabricationIR } from "./ir";
import type { FabricationIR, FabricationPartIR } from "./types";

export const BLENDER_MANIFEST_VERSION = 2;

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

export interface BlenderSampledPose {
  readonly theta_deg: number;
  readonly origin: V3;
  readonly quat_wxyz: readonly [number, number, number, number];
}

export interface BlenderAnimationSpec {
  readonly kind: "sampled_frames";
  readonly step_deg: number;
  readonly samples: readonly BlenderSampledPose[];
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
    readonly role: "mechanical" | "shell";
  };
  readonly attach_control_id?: string;
  readonly driver?: BlenderDriverSpec;
  readonly animation?: BlenderAnimationSpec;
}

export interface BlenderControlManifest {
  readonly automa_id: string;
  readonly label: string;
  readonly role: "control";
  readonly control_kind: BlenderControlKind;
  readonly target_id: string;
  readonly json_pointer_base: string;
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
  readonly animation_step_deg: number;
  readonly master_shaft_id: string;
  readonly objects: readonly BlenderObjectManifest[];
  readonly controls: readonly BlenderControlManifest[];
  readonly transmissions: readonly BlenderTransmissionSummary[];
  readonly collisions: BlenderCollisionSummary;
  readonly warnings: readonly string[];
}

const round6 = (x: number): number => Math.round(x * 1e6) / 1e6;
const roundV3 = (v: V3): V3 => [round6(v[0]), round6(v[1]), round6(v[2])];
const roundQuat = (
  q: readonly [number, number, number, number],
): readonly [number, number, number, number] => [
  round6(q[0]),
  round6(q[1]),
  round6(q[2]),
  round6(q[3]),
];

function roundFrame(f: RigidFrame3D): RigidFrame3D {
  return {
    origin: roundV3(f.origin),
    u: roundV3(f.u),
    v: roundV3(f.v),
    w: roundV3(f.w),
  };
}

function safeMeshFilename(id: string): string {
  const cleaned = id.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
  return `meshes/${cleaned || "part"}.stl`;
}

/** Sceglie un passo di campionamento animazione che divide il periodo e resta ≤ ~180 fotogrammi. */
function chooseAnimationStep(periodDeg: number, baseStepDeg: number): number {
  const candidates = [1, 2, 3, 4, 5, 6, 9, 10, 12, 15, 18, 20, 30];
  const minStep = Math.max(baseStepDeg, periodDeg / 180);
  for (const c of candidates) {
    if (c >= minStep && Math.abs(periodDeg % c) < 1e-6) return c;
  }
  return Math.max(baseStepDeg, Math.ceil(periodDeg / 180));
}

function sampleObjectAnimation(
  periodDeg: number,
  stepDeg: number,
  evalFrame: (thetaDeg: number) => RigidFrame3D | null,
): BlenderAnimationSpec | undefined {
  const samples: BlenderSampledPose[] = [];
  let prevQuat: readonly [number, number, number, number] | null = null;
  let moved = false;
  let firstOrigin: V3 | null = null;
  let firstQuat: readonly [number, number, number, number] | null = null;

  const steps = Math.max(1, Math.round(periodDeg / stepDeg));
  for (let i = 0; i <= steps; i++) {
    const theta = i === steps ? periodDeg : round6(i * stepDeg);
    const frame = evalFrame(theta);
    if (!frame) continue;
    let q = frameToQuaternionWxyz(frame);
    if (prevQuat) {
      const qDot =
        prevQuat[0] * q[0] + prevQuat[1] * q[1] + prevQuat[2] * q[2] + prevQuat[3] * q[3];
      if (qDot < 0) {
        q = [-q[0], -q[1], -q[2], -q[3]];
      }
    }
    const rOrigin = roundV3(frame.origin);
    const rQuat = roundQuat(q);
    if (!firstOrigin || !firstQuat) {
      firstOrigin = rOrigin;
      firstQuat = rQuat;
    } else if (!moved) {
      const dist = Math.hypot(
        rOrigin[0] - firstOrigin[0],
        rOrigin[1] - firstOrigin[1],
        rOrigin[2] - firstOrigin[2],
      );
      const qDot0 = Math.abs(
        firstQuat[0] * rQuat[0] +
          firstQuat[1] * rQuat[1] +
          firstQuat[2] * rQuat[2] +
          firstQuat[3] * rQuat[3],
      );
      if (dist > 1e-4 || qDot0 < 1 - 1e-6) moved = true;
    }
    prevQuat = q;
    samples.push({ theta_deg: theta, origin: rOrigin, quat_wxyz: rQuat });
  }

  if (!moved || samples.length < 2) return undefined;
  return { kind: "sampled_frames", step_deg: stepDeg, samples };
}

/**
 * Calcola l'offset locale unificato per le `parts[]` (sia con STL generato da IR sia solo proxy,
 * incluso `plane` — §10.0b).
 */
function partLocalMeshOffset(proxy: BlenderProxySpec, hasIrMesh: boolean): V3 {
  if (proxy.shape === "box") {
    const [sx, sy, szDim] = proxy.size;
    if (hasIrMesh) {
      return proxy.anchor === "min_corner"
        ? [round6(sx / 2), round6(sy / 2), 0]
        : [0, 0, round6(-szDim / 2)];
    }
    // Proxy cubo bmesh è centrato in (0, 0, 0): se `min_corner`, trasla di (+sx/2, +sy/2, +sz/2)
    return proxy.anchor === "min_corner"
      ? [round6(sx / 2), round6(sy / 2), round6(szDim / 2)]
      : [0, 0, 0];
  }
  if (proxy.shape === "cylinder") {
    if (hasIrMesh) {
      return proxy.anchor === "min_corner" ? [0, 0, 0] : [0, 0, round6(-proxy.height / 2)];
    }
    return proxy.anchor === "min_corner" ? [0, 0, round6(proxy.height / 2)] : [0, 0, 0];
  }
  // `plane`
  const [sx, sy] = proxy.size;
  if (hasIrMesh) {
    return proxy.anchor === "min_corner" ? [round6(sx / 2), round6(sy / 2), 0] : [0, 0, -1];
  }
  return proxy.anchor === "min_corner" ? [round6(sx / 2), round6(sy / 2), 0] : [0, 0, 0];
}

/**
 * Costruisce il `BlenderPackageManifest` v2 completo a partire dal `ProjectReport` del core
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
      schema_version: report.schemaVersion ?? "0.8.0",
      ir_version: ir.ir_version,
      project_name: ir.project_name,
      units: "mm",
      machine_period_deg: 360,
      animation_step_deg: 5,
      master_shaft_id: "",
      objects: [],
      controls: [],
      transmissions: [],
      collisions: { total: 0, shell_collisions: 0, items: [] },
      warnings: [...ir.warnings, "Progetto non valido: impossibile generare il manifest Blender."],
    };
  }

  const machinePeriod = graph.machinePeriodDeg ?? 360;
  const animStep = chooseAnimationStep(machinePeriod, doc.timeline.base_step_deg);
  const irById = new Map<string, FabricationPartIR>(ir.parts.map((p) => [p.id, p]));
  const objects: BlenderObjectManifest[] = [];
  const controls: BlenderControlManifest[] = [];
  const transmissions: BlenderTransmissionSummary[] = [];
  const warnings: string[] = [...ir.warnings];

  /**
   * Moto di un oggetto solidale a un albero: driver lineare `shaft_rotation` se l'albero ruota
   * con rapporto costante e l'oggetto è montato sul telaio, altrimenti posa campionata.
   */
  const rotationMotion = (
    shaftId: string,
    sense: 1 | -1,
    evalFrame: (thetaDeg: number) => RigidFrame3D | null,
    carried = false,
  ):
    | { driver: BlenderDriverSpec }
    | { animation: BlenderAnimationSpec }
    | Record<string, never> => {
    const node = graph.shafts.get(shaftId);
    if (node?.mode === "continuous" && !carried) {
      return {
        driver: { kind: "shaft_rotation", shaft_id: shaftId, ratio: toNumber(node.ratio), sense },
      };
    }
    const anim = sampleObjectAnimation(machinePeriod, animStep, evalFrame);
    return anim ? { animation: anim } : {};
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
    json_pointer_base: "/mount/safe_zone",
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

  doc.mount.forbidden_zones.forEach((fz, fzIdx) => {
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
      json_pointer_base: `/mount/forbidden_zones/${fzIdx}`,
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
        index: fzIdx,
        shape: "box",
        size: roundV3(fzSize),
        min: fz.box.min,
        max: fz.box.max,
      },
    });
  });

  doc.mount.exit_ports.forEach((ep, epIdx) => {
    const w = unit(ep.axis) ?? ([0, 0, 1] as V3);
    const basis = orthonormalBasisFromW(w);
    controls.push({
      automa_id: `ctrl_exit_port_${ep.id}`,
      label: `Apertura ${ep.id}`,
      role: "control",
      control_kind: "exit_port",
      target_id: ep.id,
      json_pointer_base: `/mount/exit_ports/${epIdx}`,
      params_hash: stableParamsHash(ep),
      frame: roundFrame({ origin: ep.position, ...basis }),
      locked_by_default: true,
      metadata:
        ep.shape === "cylinder"
          ? {
              index: epIdx,
              shape: "cylinder",
              radius: ep.radius,
              length: ep.length,
              position: ep.position,
              axis: ep.axis,
              mode: ep.mode,
            }
          : {
              index: epIdx,
              shape: "box",
              size: ep.size,
              position: ep.position,
              axis: ep.axis,
              mode: ep.mode,
            },
    });
  });

  // 2. Alberi (`shafts`) + empty di controllo assi (pose unificate via `shaftFrameAt`)
  doc.shafts.forEach((s, sIdx) => {
    const sf = shaftFrameAt(doc, graph, s.id, 0);
    if (!sf) return;
    const frameAtStart = roundFrame(sf.startFrame);
    const shaftMotion = rotationMotion(
      s.id,
      1,
      (th) => shaftFrameAt(doc, graph, s.id, th)?.startFrame ?? null,
    );

    controls.push({
      automa_id: `ctrl_shaft_${s.id}`,
      label: `Asse albero ${s.id}`,
      role: "control",
      control_kind: "shaft_axis",
      target_id: s.id,
      json_pointer_base: `/shafts/${sIdx}`,
      params_hash: stableParamsHash({
        position: s.position,
        axis: s.axis,
        span: s.span,
        diameter: s.diameter,
        ratio: sf.ratio,
      }),
      frame: roundFrame(sf.baseFrame),
      locked_by_default: true,
      metadata: {
        index: sIdx,
        position: s.position,
        axis: s.axis,
        span: s.span,
        diameter: s.diameter,
        material: s.material,
        ratio: sf.ratio,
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
        ...shaftMotion,
      });
    } else {
      objects.push({
        automa_id: s.id,
        label: `Albero ${s.id} (${s.material}, Ø${s.diameter} mm)`,
        role: "mechanical",
        category: "shaft",
        params_hash: stableParamsHash(s),
        ir_part_id: null,
        mesh_file: null,
        frame: frameAtStart,
        local_mesh_offset: [0, 0, round6(sf.length / 2)],
        proxy: {
          shape: "cylinder",
          radius: s.diameter / 2,
          height: sf.length,
          anchor: "center",
        },
        ...shaftMotion,
      });
    }
  });

  // 3. Trasmissioni (`spur_pair`, `bevel_pair_90`, `rack_pinion` — pose unificate dal core)
  for (const t of doc.transmissions) {
    if (t.kind === "spur_pair") {
      const geom = report.transmissions?.spur.get(t.id);
      const frames = geom ? spurPairFramesAt(doc, graph, t, geom, 0) : null;
      if (!geom || !frames) continue;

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
          frame: roundFrame(frames.driverFrame),
          local_mesh_offset: [0, 0, round6(-t.face_width / 2)],
          ...rotationMotion(
            t.driver_shaft_id,
            1,
            (th) => spurPairFramesAt(doc, graph, t, geom, th)?.driverFrame ?? null,
          ),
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
          frame: roundFrame(frames.drivenFrame),
          local_mesh_offset: [0, 0, round6(-t.face_width / 2)],
          ...rotationMotion(
            t.driven_shaft_id,
            frames.drivenSense,
            (th) => spurPairFramesAt(doc, graph, t, geom, th)?.drivenFrame ?? null,
          ),
        });
      }
      continue;
    }

    if (t.kind === "bevel_pair_90") {
      const geom = report.transmissions?.bevel.get(t.id);
      const frames = geom ? bevelPairFramesAt(doc, graph, t, geom, 0) : null;
      if (!geom || !frames) continue;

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

      const pushBevel = (
        irId: string,
        shaftId: string,
        gearFrame: typeof frames.driver,
        which: "driver" | "driven",
      ) => {
        const irPart = irById.get(irId);
        if (!irPart) return;
        objects.push({
          automa_id: irPart.id,
          label: irPart.label,
          role: "mechanical",
          category: "bevel_gear",
          params_hash: irPart.params_hash,
          ir_part_id: irPart.id,
          mesh_file: safeMeshFilename(irPart.id),
          frame: roundFrame(gearFrame.heelFrame),
          local_mesh_offset: [0, 0, 0],
          ...rotationMotion(
            shaftId,
            gearFrame.sense,
            (th) => bevelPairFramesAt(doc, graph, t, geom, th)?.[which].heelFrame ?? null,
          ),
        });
      };

      pushBevel(`${t.id}_driver`, t.driver_shaft_id, frames.driver, "driver");
      pushBevel(`${t.id}_driven`, t.driven_shaft_id, frames.driven, "driven");
      continue;
    }

    if (t.kind === "rack_pinion") {
      const frames = rackPinionFramesAt(doc, graph, t, 0);
      if (!frames) continue;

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
          frame: roundFrame(frames.pinionFrame),
          local_mesh_offset: [0, 0, round6(-t.face_width / 2)],
          ...rotationMotion(
            t.driver_shaft_id,
            1,
            (th) => rackPinionFramesAt(doc, graph, t, th)?.pinionFrame ?? null,
          ),
        });
      }

      const irRack = irById.get(`${t.id}_rack`);
      if (irRack) {
        const rackAnim = sampleObjectAnimation(machinePeriod, animStep, (th) =>
          resolveAttachFrame(doc, graph, { transmission_id: t.id, member: "rack" }, th),
        );
        objects.push({
          automa_id: irRack.id,
          label: irRack.label,
          role: "mechanical",
          category: "rack",
          params_hash: irRack.params_hash,
          ir_part_id: irRack.id,
          mesh_file: safeMeshFilename(irRack.id),
          frame: roundFrame(frames.rackFrame),
          local_mesh_offset: [0, 0, round6(-t.face_width / 2)],
          ...(rackAnim ? { animation: rackAnim } : {}),
        });
      }
    }
  }

  // 4. Meccanismi attivi (camme, link planari, onde) + empty di controllo perni fissi
  doc.mechanisms.forEach((m, mIdx) => {
    if (!m.enabled) return;
    const carried = Boolean(m.parent_attach);

    if (m.kind === "radial_cam") {
      const cf = radialCamFramesAt(doc, graph, m, 0);
      if (!cf) return;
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
          frame: roundFrame(cf.camFrame),
          local_mesh_offset: [0, 0, round6(-irCam.thickness_mm / 2)],
          ...rotationMotion(
            m.shaft_id,
            1,
            (th) => radialCamFramesAt(doc, graph, m, th)?.camFrame ?? null,
            carried,
          ),
        });
      }
      if (m.follower.motion === "oscillating" && cf.pivotFrame) {
        controls.push({
          automa_id: `ctrl_pivot_${m.id}`,
          label: `Perno cedente ${m.id}`,
          role: "control",
          control_kind: "ground_pivot",
          target_id: m.id,
          json_pointer_base: `/mechanisms/${mIdx}`,
          params_hash: stableParamsHash({
            pivot: m.follower.pivot,
            arm_length: m.follower.arm_length,
            layer: m.layer ?? 0,
          }),
          frame: roundFrame(cf.pivotFrame),
          locked_by_default: true,
          metadata: {
            index: mIdx,
            pivot_field: "follower/pivot",
            pivot_2d: m.follower.pivot,
            arm_length: m.follower.arm_length,
            plane: {
              origin: roundV3(cf.planeFrame.origin),
              u: roundV3(cf.planeFrame.u),
              v: roundV3(cf.planeFrame.v),
              w: roundV3(cf.planeFrame.w),
            },
          },
        });
      }
      return;
    }

    if ((PLANAR_KINDS as readonly string[]).includes(m.kind)) {
      const planar = m as Extract<typeof m, { kind: PlanarKind }>;
      const pf = planarMemberFramesAt(doc, graph, planar, 0);
      if (!pf) return;

      if (m.kind === "four_bar" && pf.groundPivotFrame) {
        controls.push({
          automa_id: `ctrl_pivot_${m.id}`,
          label: `Perno fisso ${m.id}`,
          role: "control",
          control_kind: "ground_pivot",
          target_id: m.id,
          json_pointer_base: `/mechanisms/${mIdx}`,
          params_hash: stableParamsHash({
            ground_pivot: m.ground_pivot,
            layer: m.layer ?? 0,
          }),
          frame: roundFrame(pf.groundPivotFrame),
          locked_by_default: true,
          metadata: {
            index: mIdx,
            pivot_field: "ground_pivot",
            ground_pivot_2d: m.ground_pivot,
            plane: {
              origin: roundV3(pf.planeFrame.origin),
              u: roundV3(pf.planeFrame.u),
              v: roundV3(pf.planeFrame.v),
              w: roundV3(pf.planeFrame.w),
            },
          },
        });
      } else if (m.kind === "slotted_lever" && pf.groundPivotFrame) {
        controls.push({
          automa_id: `ctrl_pivot_${m.id}`,
          label: `Fulcro leva ${m.id}`,
          role: "control",
          control_kind: "ground_pivot",
          target_id: m.id,
          json_pointer_base: `/mechanisms/${mIdx}`,
          params_hash: stableParamsHash({
            lever_pivot: m.lever_pivot,
            layer: m.layer ?? 0,
          }),
          frame: roundFrame(pf.groundPivotFrame),
          locked_by_default: true,
          metadata: {
            index: mIdx,
            pivot_field: "lever_pivot",
            lever_pivot_2d: m.lever_pivot,
            plane: {
              origin: roundV3(pf.planeFrame.origin),
              u: roundV3(pf.planeFrame.u),
              v: roundV3(pf.planeFrame.v),
              w: roundV3(pf.planeFrame.w),
            },
          },
        });
      }

      if (!pf.closed) return;

      const pushLink = (irId: string, memberName: string, withShaftDriver = false) => {
        const irPart = irById.get(irId);
        const memFrame = pf.members[memberName];
        if (!irPart || !memFrame) return;
        const evalFrame = (th: number) =>
          planarMemberFramesAt(doc, graph, planar, th)?.members[memberName] ?? null;
        const motion = withShaftDriver
          ? rotationMotion(m.shaft_id, 1, evalFrame, carried)
          : (() => {
              const anim = sampleObjectAnimation(machinePeriod, animStep, evalFrame);
              return anim ? { animation: anim } : {};
            })();
        objects.push({
          automa_id: irPart.id,
          label: irPart.label,
          role: "mechanical",
          category: irPart.category,
          params_hash: irPart.params_hash,
          ir_part_id: irPart.id,
          mesh_file: safeMeshFilename(irPart.id),
          frame: roundFrame(memFrame),
          local_mesh_offset: [0, 0, round6(-irPart.thickness_mm / 2)],
          ...motion,
        });
      };

      if (m.kind === "crank_direct") {
        pushLink(`${m.id}_crank`, "crank", true);
      } else if (m.kind === "eccentric") {
        const irDisc = irById.get(`${m.id}_disc`);
        if (irDisc) {
          // Origine del pivot sull'asse dell'albero; il disco (foro a −e nell'IR) è spostato di +e.
          const discFrame = pf.members.crank ?? pf.planeFrame;
          objects.push({
            automa_id: irDisc.id,
            label: irDisc.label,
            role: "mechanical",
            category: irDisc.category,
            params_hash: irDisc.params_hash,
            ir_part_id: irDisc.id,
            mesh_file: safeMeshFilename(irDisc.id),
            frame: roundFrame(discFrame),
            local_mesh_offset: [round6(m.eccentricity), 0, round6(-irDisc.thickness_mm / 2)],
            ...rotationMotion(
              m.shaft_id,
              1,
              (th) => {
                const stepPf = planarMemberFramesAt(doc, graph, planar, th);
                return stepPf ? (stepPf.members.crank ?? stepPf.planeFrame) : null;
              },
              carried,
            ),
          });
        }
      } else if (m.kind === "scotch_yoke") {
        pushLink(`${m.id}_crank`, "crank", true);
        pushLink(`${m.id}_yoke`, "slider", false);
      } else if (m.kind === "slider_crank") {
        pushLink(`${m.id}_crank`, "crank", true);
        pushLink(`${m.id}_rod`, "rod", false);
      } else if (m.kind === "slotted_lever") {
        pushLink(`${m.id}_crank`, "crank", true);
        pushLink(`${m.id}_lever`, "lever", false);
      } else if (m.kind === "four_bar") {
        pushLink(`${m.id}_crank`, "crank", true);
        pushLink(`${m.id}_coupler`, "coupler", false);
        pushLink(`${m.id}_rocker`, "rocker", false);
      }
      return;
    }

    if (m.kind === "multi_phase_wave") {
      const wf = waveStageFramesAt(doc, graph, m, 0);
      if (!wf) return;
      const stagePrefix = `${m.id}_stage_`;
      const stageParts = ir.parts.filter((p) => p.id.startsWith(stagePrefix));
      for (const seg of wf.stages) {
        for (const sp of stageParts) {
          const suffix = sp.id.slice(stagePrefix.length);
          const isShaftDriven = suffix === "crank" || suffix === "disc";
          const eccOffset =
            m.stage.kind === "eccentric" && suffix === "disc" ? m.stage.eccentricity : 0;
          const memberName = suffix === "yoke" ? "slider" : suffix === "disc" ? "crank" : suffix;
          const frame = isShaftDriven
            ? seg.crankFrame
            : (seg.members[memberName] ?? seg.crankFrame);
          const evalFrame = (th: number) => {
            const stepSeg = waveStageFramesAt(doc, graph, m, th)?.stages[seg.index];
            if (!stepSeg) return null;
            return isShaftDriven ? stepSeg.crankFrame : (stepSeg.members[memberName] ?? null);
          };
          const motion = isShaftDriven
            ? rotationMotion(m.shaft_id, 1, evalFrame, carried)
            : (() => {
                const anim = sampleObjectAnimation(machinePeriod, animStep, evalFrame);
                return anim ? { animation: anim } : {};
              })();
          objects.push({
            automa_id: `${m.id}_seg${seg.index}_${suffix}`,
            label: `${sp.label} #${seg.index + 1}`,
            role: "mechanical",
            category: sp.category,
            params_hash: stableParamsHash({
              base: sp.params_hash,
              segIdx: seg.index,
              segPhi: seg.segPhi,
              extraAxial: seg.axialOffset,
            }),
            ir_part_id: sp.id,
            mesh_file: safeMeshFilename(sp.id),
            frame: roundFrame(frame),
            local_mesh_offset: [round6(eccOffset), 0, round6(-sp.thickness_mm / 2)],
            ...motion,
          });
        }
      }
    }
  });

  // 5. Parti proxy / decorative (`parts[]`, collocate via `partWorldFrame` — D017)
  doc.parts.forEach((p, pIdx) => {
    const attachFrame = resolveAttachFrame(doc, graph, p.attach, 0);
    const worldFrame = partOrientedWorldFrame(doc, graph, p, 0);
    if (!attachFrame || !worldFrame) {
      warnings.push(
        `Parte "${p.id}": frame 3D non risolvibile a θ = 0, esclusa dal manifest Blender.`,
      );
      return;
    }

    const attachCtrlId = `ctrl_attach_${p.id}`;
    controls.push({
      automa_id: attachCtrlId,
      label: `Attacco ${p.id}`,
      role: "control",
      control_kind: "attach_frame",
      target_id: p.id,
      json_pointer_base: `/parts/${pIdx}`,
      params_hash: stableParamsHash({ attach: p.attach, frame: roundFrame(attachFrame) }),
      frame: roundFrame(attachFrame),
      locked_by_default: true,
      metadata: {
        index: pIdx,
        attach: p.attach,
        placement: p.placement,
        joint_type: p.joint_type,
        proxy_offset: p.proxy.offset,
      },
    });

    const irPart = irById.get(p.id);
    const proxy: BlenderProxySpec =
      p.proxy.shape === "box"
        ? { shape: "box", size: p.proxy.size, anchor: p.proxy.anchor }
        : p.proxy.shape === "cylinder"
          ? {
              shape: "cylinder",
              radius: p.proxy.radius,
              height: p.proxy.height,
              anchor: p.proxy.anchor,
            }
          : { shape: "plane", size: p.proxy.size, anchor: p.proxy.anchor };

    const localOffset = partLocalMeshOffset(proxy, Boolean(irPart));

    const partAnim =
      "mount" in p.attach
        ? undefined
        : sampleObjectAnimation(machinePeriod, animStep, (th) =>
            partOrientedWorldFrame(doc, graph, p, th, { layerStepMm: DEFAULT_LAYER_STEP_MM }),
          );

    objects.push({
      automa_id: p.id,
      label: irPart?.label ?? `Parte ${p.id}`,
      role: p.blender.role,
      category: "part",
      params_hash: irPart?.params_hash ?? stableParamsHash(p),
      ir_part_id: irPart ? irPart.id : null,
      mesh_file: irPart ? safeMeshFilename(irPart.id) : null,
      frame: roundFrame(worldFrame),
      local_mesh_offset: localOffset,
      proxy,
      blender: {
        split: p.blender.split,
        locked_manual_edits: p.blender.locked_manual_edits,
        role: p.blender.role,
      },
      attach_control_id: attachCtrlId,
      ...(partAnim ? { animation: partAnim } : {}),
    });
  });

  // 6. Riepilogo collisioni M4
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
    machine_period_deg: machinePeriod,
    animation_step_deg: animStep,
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
