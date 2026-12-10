/**
 * Catalogo dei progetti di esempio e benchmark integrati nella PWA (da `fixtures/`).
 * Caricati come testo grezzo così passano dallo stesso parser/migratore dei file locali.
 */
import benchmarkDinoWalk from "../../../../fixtures/benchmark_dino_walk.automa.json?raw";
import benchmarkHandCrankBird from "../../../../fixtures/benchmark_hand_crank_bird.automa.json?raw";
import benchmarkKoiWave from "../../../../fixtures/benchmark_koi_wave.automa.json?raw";
import benchmarkWoodpecker from "../../../../fixtures/benchmark_woodpecker.automa.json?raw";
import pedestalHeadAndLeg from "../../../../fixtures/pedestal_head_and_leg.automa.json?raw";
import synthesizedWalkingPath from "../../../../fixtures/synthesized_walking_path.automa.json?raw";
import wallBevelAndLinkages from "../../../../fixtures/wall_bevel_and_linkages.automa.json?raw";
import woodpeckerCamWaveRack from "../../../../fixtures/woodpecker_cam_wave_rack.automa.json?raw";

export interface ExampleProject {
  id: string;
  label: string;
  raw: string;
}

export const EXAMPLE_PROJECTS: readonly ExampleProject[] = [
  {
    id: "pedestal_head_and_leg",
    label: "Piedistallo testa e gamba (base)",
    raw: pedestalHeadAndLeg,
  },
  {
    id: "wall_bevel_and_linkages",
    label: "Parete coniche e leveraggi",
    raw: wallBevelAndLinkages,
  },
  {
    id: "woodpecker_cam_wave_rack",
    label: "Test M2 (camma, onda, cremagliera)",
    raw: woodpeckerCamWaveRack,
  },
  {
    id: "benchmark_woodpecker",
    label: "Benchmark · Picchio (camma snap)",
    raw: benchmarkWoodpecker,
  },
  {
    id: "benchmark_koi_wave",
    label: "Benchmark · Koi (onda multi-fase)",
    raw: benchmarkKoiWave,
  },
  {
    id: "benchmark_dino_walk",
    label: "Benchmark · Dinosauro (camminata 4-bar)",
    raw: benchmarkDinoWalk,
  },
  {
    id: "benchmark_hand_crank_bird",
    label: "Benchmark · Uccello a manovella",
    raw: benchmarkHandCrankBird,
  },
  {
    id: "synthesized_walking_path",
    label: "Sintesi M6 · Camminata 4-bar (path)",
    raw: synthesizedWalkingPath,
  },
] as const;

export const DEFAULT_EXAMPLE_ID = "pedestal_head_and_leg";
