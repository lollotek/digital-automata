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
  envelopeSlabPortExcess,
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
  /** Percorso JSON del secondo corpo (solo `part_collision`, es. `parts[2]`), altrimenti `null`. */
  other_path: string | null;
  /** Angolo θ (gradi) del picco di penetrazione, oppure `null` per violazioni puramente statiche. */
  theta_deg: number | null;
  /**
   * Finestra più stretta, sul periodo macchina letto in modo circolare, che contiene tutti i
   * campioni in violazione: da `first_theta_deg` a `last_theta_deg` in verso crescente. Se
   * `first_theta_deg > last_theta_deg` la finestra attraversa `θ = 0`.
   */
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
  otherPath: string | null;
  isStatic: boolean;
  worstTheta: number;
  /** Indici (crescenti) dei campioni in cui la violazione è presente. */
  sampleIndices: number[];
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
  const wallSlabObbs = mount.wallSlabs.map((slab, i) => ({
    slab,
    skin: mount.wallSkins[i] ?? slab,
    obb: obbFromAabb(slab),
  }));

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
  let currentSample = 0;

  const record = (
    code: CollisionCode,
    path: string,
    targetId: string,
    otherId: string | null,
    isStatic: boolean,
    thetaDeg: number,
    penetration: number,
    message: string,
    otherPath: string | null = null,
  ) => {
    const key = `${code}|${path}|${otherId ?? ""}`;
    const existing = events.get(key);
    if (!existing) {
      events.set(key, {
        code,
        path,
        targetId,
        otherId,
        otherPath,
        isStatic,
        worstTheta: thetaDeg,
        sampleIndices: [currentSample],
        maxPenetration: penetration,
        message,
      });
      return;
    }
    if (existing.sampleIndices[existing.sampleIndices.length - 1] !== currentSample) {
      existing.sampleIndices.push(currentSample);
    }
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
    currentSample = sIdx;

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
          for (const { slab, skin, obb } of wallSlabObbs) {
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
            const excess = envelopeSlabPortExcess(body.envelope, skin, portEnvs, CONTACT_EPS);
            if (excess > 0) {
              record(
                "exit_port_violation",
                body.path,
                body.id,
                "mount",
                body.isStatic,
                thetaDeg,
                Number.isFinite(excess) ? excess : outMount,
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
            wallSlabObbs.every(({ skin }) =>
              envelopeSlabCoveredByPorts(body.envelope, skin, portEnvs, CONTACT_EPS),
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
            second.path,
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
    const window = ev.isStatic
      ? null
      : circularWindow(
          ev.sampleIndices,
          sampling.samples.map((smp) => smp.thetaDeg),
          sampling.periodDeg,
        );
    eventList.push({
      code: ev.code,
      path: ev.path,
      target_id: ev.targetId,
      other_id: ev.otherId,
      other_path: ev.otherPath,
      theta_deg: theta,
      first_theta_deg: window ? window.first : null,
      last_theta_deg: window ? window.last : null,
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

  const steps = stepRange(
    sampling.samples.map((smp) => smp.thetaDeg),
    sampling.periodDeg,
  );
  return {
    diagnostics,
    derived: {
      samples_evaluated: sampling.samples.length,
      base_step_deg: sampling.baseStepDeg,
      min_step_deg: steps.min,
      max_step_deg: steps.max,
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
    skin: MountGeometry["wallSkins"][number];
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
  // Sporgenza massima (mm) fuori dal corridoio nelle pareti attraversate: misura che cresce
  // quanto più il componente esce dall'apertura, a differenza della penetrazione nella lastra
  // (limitata dallo spessore della parete).
  let worstExcess = 0;
  let uncoveredWall = false;

  for (const { skin, obb } of wallSlabObbs) {
    const pen = envelopesIntersect(body.envelope, obb, CONTACT_EPS);
    if (pen <= 0) continue;
    hitWall = true;
    const excess = envelopeSlabPortExcess(body.envelope, skin, portEnvs, CONTACT_EPS);
    if (excess > 0) {
      uncoveredWall = true;
      if (pen > worstWallPen) worstWallPen = pen;
      if (Number.isFinite(excess) && excess > worstExcess) worstExcess = excess;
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
        worstExcess > 0 ? worstExcess : worstWallPen,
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
        penMount,
        `${body.id} (esterno) urta il guscio del supporto (penetrazione ${r1(penMount)} mm)`,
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

/**
 * Finestra circolare più stretta che contiene tutti i campioni in violazione (`indices`, crescenti,
 * su `count` campioni ordinati del periodo macchina). Il complemento è l'arco più lungo di
 * campioni consecutivi **senza** violazione; se non ce ne sono la violazione copre tutto il ciclo.
 */
export function circularWindow(
  indices: readonly number[],
  thetas: readonly number[],
  periodDeg: number,
): { first: number; last: number } | null {
  const n = indices.length;
  const count = thetas.length;
  if (n === 0) return null;
  const at = (i: number) => thetas[i] as number;
  if (n === count) return { first: at(0), last: at(count - 1) };
  let bestGap = -1;
  let first = indices[0] as number;
  let last = indices[n - 1] as number;
  for (let k = 0; k < n; k++) {
    const a = indices[k] as number;
    const b = indices[(k + 1) % n] as number;
    const wraps = k + 1 === n;
    const consecutive = wraps ? a === count - 1 && b === 0 : b === a + 1;
    if (consecutive) continue;
    const gap = wraps ? at(b) + periodDeg - at(a) : at(b) - at(a);
    if (gap > bestGap) {
      bestGap = gap;
      first = b;
      last = a;
    }
  }
  return { first: at(first), last: at(last) };
}

/**
 * Passo minimo e massimo (gradi, arrotondati al millesimo) tra campioni consecutivi ordinati,
 * chiudendo il periodo. Calcolato qui dai θ effettivi invece di leggere i valori accumulati
 * dal campionamento: con Node 24.12 l'ottimizzatore di V8 restituiva in modo intermittente il
 * passo di un'altra analisi (vedi il test sul campionamento adattivo).
 */
export function stepRange(
  thetas: readonly number[],
  periodDeg: number,
): { min: number; max: number } {
  let min = Number.POSITIVE_INFINITY;
  let max = 0;
  for (let i = 0; i < thetas.length; i++) {
    const t0 = thetas[i] as number;
    const t1 = i + 1 < thetas.length ? (thetas[i + 1] as number) : periodDeg;
    const dt = t1 - t0;
    if (dt < min) min = dt;
    if (dt > max) max = dt;
  }
  if (!Number.isFinite(min)) min = periodDeg;
  return { min: Math.round(min * 1000) / 1000, max: Math.round(max * 1000) / 1000 };
}
