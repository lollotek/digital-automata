/**
 * Analisi di volumi, zone vietate, aperture (`exit_ports`) e collisioni sul periodo macchina
 * (docs/schema_json.md §5 regola 6, docs/spec.md §3.5, docs/roadmap.md M4).
 */
import type { Automa } from "@da/schema";
import type { Diagnostic } from "../diagnostics";
import type { KinematicGraph } from "../graph";
import type { TransmissionAnalysis } from "../transmissions";
import {
  buildMountGeometry,
  type CollisionBody,
  type MountGeometry,
  shouldSkipPair,
} from "./envelopes";
import {
  CONTACT_EPS,
  envelopeProtrusionOutsideAabb,
  envelopeSlabCoveredByPorts,
  envelopesIntersect,
  obbFromAabb,
} from "./primitives";
import { buildAdaptiveSamples } from "./sampling";

export const COLLISION_RULES = [
  "volumi: componenti interni dentro safe_zone",
  "zone vietate: nessuna intersezione con forbidden_zones",
  "guscio e aperture: componenti esterni fuori dal supporto salvo passaggio da exit_ports",
  "collisioni: nessuna interferenza tra inviluppi semplificati sul periodo macchina (campionamento adattivo)",
] as const;

export type CollisionCode =
  | "safe_zone_violation"
  | "forbidden_zone_violation"
  | "mount_collision"
  | "exit_port_violation"
  | "part_collision";

export interface CollisionEventDerived {
  code: CollisionCode;
  path: string;
  target_id: string;
  other_id: string | null;
  /** Angolo θ (gradi) del picco di penetrazione, oppure `null` per violazioni puramente statiche. */
  theta_deg: number | null;
  first_theta_deg: number | null;
  last_theta_deg: number | null;
  max_penetration_mm: number;
}

export interface CollisionsDerived {
  samples_evaluated: number;
  base_step_deg: number;
  min_step_deg: number;
  max_step_deg: number;
  adaptive_refinements: number;
  volume_violations: number;
  part_collisions: number;
  events: CollisionEventDerived[];
}

export interface CollisionsAnalysis {
  diagnostics: Diagnostic[];
  derived: CollisionsDerived;
}

export interface CollisionOptions {
  /** Passo base di campionamento (gradi); se omesso usa `doc.timeline.base_step_deg`. */
  baseStepDeg?: number;
  /** Passo assiale (mm) tra livelli `layer`. */
  layerStepMm?: number;
}

interface EventAccumulator {
  code: CollisionCode;
  path: string;
  targetId: string;
  otherId: string | null;
  isStatic: boolean;
  worstTheta: number;
  firstTheta: number;
  lastTheta: number;
  maxPenetration: number;
  message: string;
}

const r1 = (x: number) => Math.round(x * 10) / 10;

export function analyzeCollisions(
  doc: Automa,
  graph: KinematicGraph,
  transmissions: TransmissionAnalysis,
  options: CollisionOptions = {},
): CollisionsAnalysis {
  const diagnostics: Diagnostic[] = [];
  const mount = buildMountGeometry(doc);
  const sampling = buildAdaptiveSamples(doc, graph, transmissions, options);

  if (sampling.capped) {
    diagnostics.push({
      code: "collision_sampling_capped",
      severity: "warning",
      path: "timeline.base_step_deg",
      message: `campionamento collisioni limitato a ${sampling.samples.length} campioni sul periodo macchina`,
    });
  }

  const portEnvs = mount.exitPorts.map((p) => p.envelope);
  const mountObb = obbFromAabb(mount.mountBox);
  const forbiddenObbs = mount.forbiddenZones.map((fz) => ({ fz, obb: obbFromAabb(fz.box) }));
  const wallSlabObbs = mount.wallSlabs.map((slab) => ({ slab, obb: obbFromAabb(slab) }));

  // Mappa dei meccanismi interni: serve a distinguere un'asta esterna che attraversa il guscio
  // (collegata a un meccanismo/trasmissione interna → `exit_port_violation`) da una leva esterna
  // che urta il guscio dall'esterno (`mount_collision`).
  const internalMechIds = new Set(
    doc.mechanisms.filter((m) => m.placement === "internal").map((m) => m.id),
  );
  const internalShaftIds = new Set(
    doc.shafts.filter((s) => s.placement === "internal").map((s) => s.id),
  );
  const internalTxIds = new Set(
    doc.transmissions.filter((t) => internalShaftIds.has(t.driver_shaft_id)).map((t) => t.id),
  );

  const events = new Map<string, EventAccumulator>();

  const record = (
    code: CollisionCode,
    path: string,
    targetId: string,
    otherId: string | null,
    isStatic: boolean,
    thetaDeg: number,
    penetration: number,
    message: string,
  ) => {
    const key = `${code}|${path}|${otherId ?? ""}`;
    const existing = events.get(key);
    if (!existing) {
      events.set(key, {
        code,
        path,
        targetId,
        otherId,
        isStatic,
        worstTheta: thetaDeg,
        firstTheta: thetaDeg,
        lastTheta: thetaDeg,
        maxPenetration: penetration,
        message,
      });
      return;
    }
    if (thetaDeg < existing.firstTheta) existing.firstTheta = thetaDeg;
    if (thetaDeg > existing.lastTheta) existing.lastTheta = thetaDeg;
    if (penetration > existing.maxPenetration + 1e-6) {
      existing.maxPenetration = penetration;
      existing.worstTheta = thetaDeg;
      existing.message = message;
    }
  };

  for (let sIdx = 0; sIdx < sampling.samples.length; sIdx++) {
    const sample = sampling.samples[sIdx];
    if (!sample) continue;
    const { thetaDeg, bodies } = sample;
    const isFirstSample = sIdx === 0;

    // 1. Verifiche per singolo corpo (safe_zone, forbidden_zones, guscio + exit_ports)
    for (const body of bodies) {
      if (body.isStatic && !isFirstSample) continue;

      // 1a. Zone vietate (`forbidden_zones`): valgono per tutti i componenti non-mount
      for (const { fz, obb } of forbiddenObbs) {
        const pen = envelopesIntersect(body.envelope, obb, CONTACT_EPS);
        if (pen > 0) {
          record(
            "forbidden_zone_violation",
            body.path,
            body.id,
            fz.id,
            body.isStatic,
            thetaDeg,
            pen,
            `${body.id} entra nella zona vietata "${fz.id}" (penetrazione ${r1(pen)} mm)`,
          );
        }
      }

      // 1b. Alberi: ammessi in safe_zone e nelle pareti (sedi cuscinetto), ma se escono da mountBox
      //     devono attraversare la parete dentro un `exit_port`.
      if (body.category === "shaft") {
        const outMount = envelopeProtrusionOutsideAabb(body.envelope, mount.mountBox, CONTACT_EPS);
        if (outMount > 0) {
          for (const { slab, obb } of wallSlabObbs) {
            const pen = envelopesIntersect(body.envelope, obb, CONTACT_EPS);
            if (pen <= 0) continue;
            // Verifica solo le lastre effettivamente attraversate verso l'esterno (dove l'albero sporge)
            const slabCrossesOuter =
              (slab.min[0] <= mount.mountBox.min[0] + CONTACT_EPS &&
                body.envelope.aabb.min[0] < mount.mountBox.min[0] - CONTACT_EPS) ||
              (slab.max[0] >= mount.mountBox.max[0] - CONTACT_EPS &&
                body.envelope.aabb.max[0] > mount.mountBox.max[0] + CONTACT_EPS) ||
              (slab.min[1] <= mount.mountBox.min[1] + CONTACT_EPS &&
                body.envelope.aabb.min[1] < mount.mountBox.min[1] - CONTACT_EPS) ||
              (slab.max[1] >= mount.mountBox.max[1] - CONTACT_EPS &&
                body.envelope.aabb.max[1] > mount.mountBox.max[1] + CONTACT_EPS) ||
              (slab.min[2] <= mount.mountBox.min[2] + CONTACT_EPS &&
                body.envelope.aabb.min[2] < mount.mountBox.min[2] - CONTACT_EPS) ||
              (slab.max[2] >= mount.mountBox.max[2] - CONTACT_EPS &&
                body.envelope.aabb.max[2] > mount.mountBox.max[2] + CONTACT_EPS);
            if (!slabCrossesOuter) continue;
            if (!envelopeSlabCoveredByPorts(body.envelope, slab, portEnvs, CONTACT_EPS)) {
              record(
                "exit_port_violation",
                body.path,
                body.id,
                "mount",
                body.isStatic,
                thetaDeg,
                outMount,
                `l'albero ${body.id} esce dal supporto senza passare da un'apertura (exit_port)`,
              );
            }
          }
        }
        continue;
      }

      // 1c. Componenti interni (parti, trasmissioni, meccanismi) → dentro `safe_zone`
      if (body.placement === "internal") {
        const outSafe = envelopeProtrusionOutsideAabb(body.envelope, mount.safeZone, CONTACT_EPS);
        if (outSafe > 0) {
          // Eccezione fisica: un braccio di un meccanismo interno (es. coupler_point) che esce
          // dalla safe_zone esclusivamente passando attraverso un corridoio `exit_port`.
          const passesThroughPort =
            body.category === "mechanism" &&
            portEnvs.length > 0 &&
            portEnvs.some((pe) => envelopesIntersect(body.envelope, pe, CONTACT_EPS) > 0) &&
            wallSlabObbs.every(({ slab }) =>
              envelopeSlabCoveredByPorts(body.envelope, slab, portEnvs, CONTACT_EPS),
            );
          if (!passesThroughPort) {
            record(
              "safe_zone_violation",
              body.path,
              body.id,
              "safe_zone",
              body.isStatic,
              thetaDeg,
              outSafe,
              `${body.id} esce dalla zona utile safe_zone di ${r1(outSafe)} mm`,
            );
          }
        }
        continue;
      }

      // 1d. Componenti esterni → fuori dal guscio salvo passaggio da un corridoio `exit_port`
      if (body.placement === "external") {
        checkExternalAgainstMount(
          body,
          mount,
          mountObb,
          wallSlabObbs,
          portEnvs,
          internalMechIds,
          internalTxIds,
          thetaDeg,
          record,
        );
      }
    }

    // 2. Collisioni tra coppie di inviluppi
    for (let i = 0; i < bodies.length; i++) {
      const a = bodies[i];
      if (!a) continue;
      for (let j = i + 1; j < bodies.length; j++) {
        const b = bodies[j];
        if (!b) continue;
        if (a.isStatic && b.isStatic && !isFirstSample) continue;
        if (shouldSkipPair(a, b)) continue;
        const pen = envelopesIntersect(a.envelope, b.envelope, CONTACT_EPS);
        if (pen > 0) {
          // Ordine canonico per chiave stabile
          const [first, second] = a.path <= b.path ? [a, b] : [b, a];
          record(
            "part_collision",
            first.path,
            first.id,
            second.id,
            first.isStatic && second.isStatic,
            thetaDeg,
            pen,
            `collisione tra ${first.id} e ${second.id} (penetrazione ${r1(pen)} mm)`,
          );
        }
      }
    }
  }

  const eventList: CollisionEventDerived[] = [];
  let volumeViolations = 0;
  let partCollisions = 0;

  for (const ev of events.values()) {
    if (ev.code === "part_collision") partCollisions++;
    else volumeViolations++;

    const theta = ev.isStatic ? null : ev.worstTheta;
    eventList.push({
      code: ev.code,
      path: ev.path,
      target_id: ev.targetId,
      other_id: ev.otherId,
      theta_deg: theta,
      first_theta_deg: ev.isStatic ? null : ev.firstTheta,
      last_theta_deg: ev.isStatic ? null : ev.lastTheta,
      max_penetration_mm: Math.round(ev.maxPenetration * 1000) / 1000,
    });

    diagnostics.push({
      code: ev.code,
      severity: "error",
      path: ev.path,
      message: ev.message,
      ...(theta !== null ? { theta_deg: theta } : {}),
    });
  }

  return {
    diagnostics,
    derived: {
      samples_evaluated: sampling.samples.length,
      base_step_deg: sampling.baseStepDeg,
      min_step_deg: Math.round(sampling.minStepDeg * 1000) / 1000,
      max_step_deg: Math.round(sampling.maxStepDeg * 1000) / 1000,
      adaptive_refinements: sampling.adaptiveRefinements,
      volume_violations: volumeViolations,
      part_collisions: partCollisions,
      events: eventList,
    },
  };
}

function checkExternalAgainstMount(
  body: CollisionBody,
  mount: MountGeometry,
  mountObb: ReturnType<typeof obbFromAabb>,
  wallSlabObbs: readonly {
    slab: MountGeometry["wallSlabs"][number];
    obb: ReturnType<typeof obbFromAabb>;
  }[],
  portEnvs: readonly MountGeometry["exitPorts"][number]["envelope"][],
  internalMechIds: ReadonlySet<string>,
  internalTxIds: ReadonlySet<string>,
  thetaDeg: number,
  record: (
    code: CollisionCode,
    path: string,
    targetId: string,
    otherId: string | null,
    isStatic: boolean,
    thetaDeg: number,
    penetration: number,
    message: string,
  ) => void,
): void {
  const penMount = envelopesIntersect(body.envelope, mountObb, CONTACT_EPS);
  if (penMount <= 0) return;

  const isBridgingFromInternal =
    (body.mechanismId !== undefined && internalMechIds.has(body.mechanismId)) ||
    (body.transmissionId !== undefined && internalTxIds.has(body.transmissionId));

  let hitWall = false;
  let worstWallPen = 0;
  let uncoveredWall = false;

  for (const { slab, obb } of wallSlabObbs) {
    const pen = envelopesIntersect(body.envelope, obb, CONTACT_EPS);
    if (pen <= 0) continue;
    hitWall = true;
    if (!envelopeSlabCoveredByPorts(body.envelope, slab, portEnvs, CONTACT_EPS)) {
      uncoveredWall = true;
      if (pen > worstWallPen) worstWallPen = pen;
    }
  }

  if (uncoveredWall) {
    const touchesPort = portEnvs.some(
      (pe) => envelopesIntersect(body.envelope, pe, CONTACT_EPS) > 0,
    );
    if (isBridgingFromInternal || touchesPort) {
      record(
        "exit_port_violation",
        body.path,
        body.id,
        "mount",
        body.isStatic,
        thetaDeg,
        worstWallPen,
        `${body.id} attraversa la parete del supporto fuori dal corridoio di un'apertura (exit_port)`,
      );
    } else {
      record(
        "mount_collision",
        body.path,
        body.id,
        "mount",
        body.isStatic,
        thetaDeg,
        worstWallPen,
        `${body.id} (esterno) urta il guscio del supporto (penetrazione ${r1(worstWallPen)} mm)`,
      );
    }
    return;
  }

  // Se non ha nemmeno toccato una parete del guscio ma interseca mountBox, è completamente
  // intrappolato dentro safe_zone pur essendo dichiarato `placement: "external"`.
  if (!hitWall && envelopeProtrusionOutsideAabb(body.envelope, mount.mountBox, CONTACT_EPS) === 0) {
    record(
      "mount_collision",
      body.path,
      body.id,
      "mount",
      body.isStatic,
      thetaDeg,
      penMount,
      `${body.id} è dichiarato esterno ma si trova interamente dentro il supporto`,
    );
  }
}
