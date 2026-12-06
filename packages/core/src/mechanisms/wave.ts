/**
 * Onda multi-fase (`multi_phase_wave`, D003, docs/schema_json.md §2–§3.1):
 * composizione di `segment_count` stadi planari uguali (`eccentric`, `scotch_yoke`
 * o `four_bar`) sfasati di `phase_step_deg` e spaziati assialmente di `pitch`.
 *
 * Ogni stadio `n` (0-indexed) espone il membro `segment_<n>`:
 * - `eccentric` → `follower` (corsa in mm);
 * - `scotch_yoke` → `slider` (corsa in mm);
 * - `four_bar` → `coupler_point` (punto `[u, v]` se definito) altrimenti `rocker` (gradi).
 */
import { type Mechanism, WAVE_SEGMENT_RE } from "@da/schema";
import { type MemberPose, type PlanarMechanism, type PlanarPose, solvePlanar } from "./solvers";

export type MultiPhaseWave = Extract<Mechanism, { kind: "multi_phase_wave" }>;

export interface WaveSegmentPose {
  index: number;
  member: string;
  /** Offset assiale rispetto all'origine del meccanismo (`index × pitch`). */
  axialOffset: number;
  /** Angolo di manovella dello stadio (gradi). */
  phiDeg: number;
  pose: PlanarPose;
  /** Posa del membro d'uscita esposto come `segment_<index>`. */
  output: MemberPose | null;
}

export interface WavePose {
  closed: boolean;
  /** Nome del membro interno dello stadio esposto da ogni segmento. */
  outputMember: string;
  segments: WaveSegmentPose[];
}

/** Nome del membro interno dello stadio esposto da `segment_<n>`. */
export function waveStageOutputMember(stage: MultiPhaseWave["stage"]): string {
  switch (stage.kind) {
    case "eccentric":
      return "follower";
    case "scotch_yoke":
      return "slider";
    case "four_bar":
      return stage.coupler_point ? "coupler_point" : "rocker";
  }
}

/** Adatta lo stadio di `multi_phase_wave` al tipo `PlanarMechanism` per riusare `solvePlanar`. */
export function waveStageAsPlanar(wave: MultiPhaseWave): PlanarMechanism {
  return {
    ...wave.stage,
    id: wave.id,
    enabled: wave.enabled,
    placement: wave.placement,
    shaft_id: wave.shaft_id,
    axial_position: wave.axial_position,
    u_axis: wave.u_axis,
    layer: wave.layer,
    phase_offset_deg: wave.phase_offset_deg,
  };
}

/** Estrae l'indice numerico di un membro `segment_<n>`, oppure `null`. */
export function parseWaveSegmentIndex(member: string, segmentCount: number): number | null {
  const match = WAVE_SEGMENT_RE.exec(member);
  if (!match) return null;
  const idx = Number(match[1]);
  return idx >= 0 && idx < segmentCount ? idx : null;
}

/** Risolve un singolo stadio `index` all'angolo di manovella base `phiDeg` dell'onda. */
export function solveWaveSegment(
  wave: MultiPhaseWave,
  phiDeg: number,
  index: number,
): WaveSegmentPose {
  const stagePlanar = waveStageAsPlanar(wave);
  const outputMember = waveStageOutputMember(wave.stage);
  const segPhi = phiDeg + index * wave.phase_step_deg;
  const pose = solvePlanar(stagePlanar, segPhi);
  return {
    index,
    member: `segment_${index}`,
    axialOffset: index * wave.pitch,
    phiDeg: segPhi,
    pose,
    output: pose.members[outputMember] ?? null,
  };
}

/** Risolve tutti gli stadi dell'onda all'angolo di manovella base `phiDeg`. */
export function solveWave(wave: MultiPhaseWave, phiDeg: number): WavePose {
  const outputMember = waveStageOutputMember(wave.stage);
  const segments: WaveSegmentPose[] = [];
  let closed = true;
  for (let i = 0; i < wave.segment_count; i++) {
    const seg = solveWaveSegment(wave, phiDeg, i);
    if (!seg.pose.closed) closed = false;
    segments.push(seg);
  }
  return { closed, outputMember, segments };
}
