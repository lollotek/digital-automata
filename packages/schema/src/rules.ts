/**
 * Regole strutturali di `automa.json` (docs/schema_json.md §5, punti 1 e 7).
 *
 * Verificano la coerenza tra parti del documento senza fare cinematica:
 * id univoci, riferimenti esistenti, fasi contigue, combinazioni di campi.
 * Le regole cinematiche (grafo, interassi, Grashof, gravità, collisioni)
 * arrivano con `packages/core` nelle milestone M1–M4.
 */
import {
  type Automa,
  type CamPhase,
  MECHANISM_MEMBERS,
  TRANSMISSION_MEMBERS,
  WAVE_SEGMENT_RE,
} from "./automa";

export type IssueCode =
  | "schema"
  | "duplicate_id"
  | "unknown_reference"
  | "invalid_member"
  | "same_shaft"
  | "invalid_range"
  | "zero_vector"
  | "u_axis_not_perpendicular"
  | "rack_direction_not_perpendicular"
  | "cam_phases_not_contiguous"
  | "cam_phase_lift"
  | "snap_requires_free_return"
  | "follower_incomplete"
  | "follower_unexpected_field"
  | "motion_definition"
  | "calibration_selected_not_in_series"
  | "retainer_on_non_printed_shaft";

export interface Issue {
  code: IssueCode;
  /** Percorso JSON del campo coinvolto, es. `mechanisms[0].phases[2]`. */
  path: string;
  message: string;
}

/** Regole verificate da `checkRules`, mostrate nel report di validazione. */
export const STRUCTURAL_RULES = [
  "id univoci in tutto il documento",
  "riferimenti a alberi, meccanismi, trasmissioni e parti esistenti",
  "membri collegabili validi per il tipo di meccanismo o trasmissione",
  "intervalli min < max (span, safe_zone, zone vietate, soglie angolo di pressione)",
  "vettori non nulli (assi, direzioni, normali, fulcri) e u_axis perpendicolare all'albero",
  "direzione della cremagliera perpendicolare all'albero del pignone",
  "fasi delle camme contigue su 0–360° e coerenti con le leggi (dwell, drop, snap)",
  "`snap` solo con ritorno gravity o spring_external",
  "cedente coerente con tipo di moto e contatto",
  "moti: keys oppure params, chiavi in ordine",
  "provini: valore scelto presente nella serie",
  "raccordi d_shaft/circlip solo su alberi stampati",
] as const;

const EPS = 1e-9;

type V3 = readonly [number, number, number];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: readonly number[]) => Math.hypot(...a);

export function checkRules(doc: Automa): Issue[] {
  const issues: Issue[] = [];
  const add = (code: IssueCode, path: string, message: string): void => {
    issues.push({ code, path, message });
  };

  // --- id univoci -----------------------------------------------------------
  const ids = new Map<string, string>();
  const register = (id: string, path: string) => {
    const prev = ids.get(id);
    if (prev) add("duplicate_id", path, `id "${id}" già usato in ${prev}`);
    else ids.set(id, path);
  };
  const collections: [string, readonly { id: string }[]][] = [
    ["mount.forbidden_zones", doc.mount.forbidden_zones],
    ["mount.exit_ports", doc.mount.exit_ports],
    ["fasteners.printable_retainers", doc.fasteners.printable_retainers],
    ["calibration_tests", doc.calibration_tests],
    ["drives", doc.drives],
    ["shafts", doc.shafts],
    ["transmissions", doc.transmissions],
    ["mechanisms", doc.mechanisms],
    ["motions", doc.motions],
    ["parts", doc.parts],
  ];
  for (const [name, items] of collections) {
    for (const [i, item] of items.entries()) register(item.id, `${name}[${i}]`);
  }

  const shafts = new Map(doc.shafts.map((s) => [s.id, s]));
  const mechanisms = new Map(doc.mechanisms.map((m) => [m.id, m]));
  const transmissions = new Map(doc.transmissions.map((t) => [t.id, t]));

  const needShaft = (id: string, path: string) => {
    if (!shafts.has(id)) add("unknown_reference", path, `albero "${id}" inesistente`);
  };

  // --- intervalli e vettori -------------------------------------------------
  const checkBox = (box: { min: V3; max: V3 }, path: string) => {
    for (let k = 0; k < 3; k++) {
      if (!((box.min[k] ?? 0) < (box.max[k] ?? 0))) {
        add("invalid_range", path, `min[${k}] deve essere minore di max[${k}]`);
      }
    }
  };
  checkBox(doc.mount.safe_zone, "mount.safe_zone");
  for (const [i, z] of doc.mount.forbidden_zones.entries()) {
    checkBox(z.box, `mount.forbidden_zones[${i}].box`);
  }
  doc.mount.exit_ports.forEach((p, i) => {
    if (norm(p.axis) < EPS) add("zero_vector", `mount.exit_ports[${i}].axis`, "asse nullo");
  });
  if (norm(doc.world.gravity.direction) < EPS && doc.world.gravity.magnitude_mm_s2 > 0) {
    add("zero_vector", "world.gravity.direction", "direzione della gravità nulla");
  }

  // --- timeline, drive, alberi ----------------------------------------------
  needShaft(doc.timeline.master_shaft_id, "timeline.master_shaft_id");
  for (const [i, d] of doc.drives.entries()) needShaft(d.shaft_id, `drives[${i}].shaft_id`);
  doc.shafts.forEach((s, i) => {
    if (norm(s.axis) < EPS) add("zero_vector", `shafts[${i}].axis`, "asse nullo");
    if (!(s.span[0] < s.span[1])) add("invalid_range", `shafts[${i}].span`, "span[0] < span[1]");
  });

  // --- trasmissioni ---------------------------------------------------------
  doc.transmissions.forEach((t, i) => {
    const p = `transmissions[${i}]`;
    needShaft(t.driver_shaft_id, `${p}.driver_shaft_id`);
    if ("driven_shaft_id" in t) {
      needShaft(t.driven_shaft_id, `${p}.driven_shaft_id`);
      if (t.driven_shaft_id === t.driver_shaft_id) {
        add("same_shaft", p, "albero motore e condotto coincidono");
      }
    }
    if (t.kind === "rack_pinion") {
      const shaft = shafts.get(t.driver_shaft_id);
      if (norm(t.rack_direction) < EPS) {
        add("zero_vector", `${p}.rack_direction`, "direzione della cremagliera nulla");
      } else if (shaft && norm(shaft.axis) > EPS) {
        const cos =
          Math.abs(dot(t.rack_direction, shaft.axis)) / (norm(t.rack_direction) * norm(shaft.axis));
        if (cos > 1e-6) {
          add(
            "rack_direction_not_perpendicular",
            `${p}.rack_direction`,
            "la cremagliera deve scorrere perpendicolare all'albero del pignone",
          );
        }
      }
    }
  });

  // --- meccanismi -----------------------------------------------------------
  doc.mechanisms.forEach((m, i) => {
    const p = `mechanisms[${i}]`;
    needShaft(m.shaft_id, `${p}.shaft_id`);
    const shaft = shafts.get(m.shaft_id);
    if (norm(m.u_axis) < EPS) add("zero_vector", `${p}.u_axis`, "u_axis nullo");
    else if (shaft && norm(shaft.axis) > EPS) {
      const cos = Math.abs(dot(m.u_axis, shaft.axis)) / (norm(m.u_axis) * norm(shaft.axis));
      if (cos > 1e-6) {
        add(
          "u_axis_not_perpendicular",
          `${p}.u_axis`,
          "u_axis deve essere perpendicolare all'asse dell'albero",
        );
      }
    }

    // Direzioni nel piano [u, v] dei meccanismi e degli stadi delle onde.
    const planar = m.kind === "multi_phase_wave" ? m.stage : m;
    const planarPath = m.kind === "multi_phase_wave" ? `${p}.stage` : p;
    if ("direction" in planar && norm(planar.direction) < EPS) {
      add("zero_vector", `${planarPath}.direction`, "direzione nulla");
    }

    if (m.kind === "radial_cam") {
      checkCamPhases(m.phases, `${p}.phases`, add);
      const f = m.follower;
      const fp = `${p}.follower`;
      if (f.contact === "roller" && f.roller_radius === undefined) {
        add("follower_incomplete", fp, "cedente a rullo senza roller_radius");
      }
      if (f.contact !== "roller" && f.roller_radius !== undefined) {
        add(
          "follower_unexpected_field",
          `${fp}.roller_radius`,
          "roller_radius è ammesso solo con contatto roller",
        );
      }
      if (f.motion === "translating" && norm(f.direction) < EPS) {
        add("zero_vector", `${fp}.direction`, "direzione del cedente nulla");
      }
      if (f.motion === "oscillating" && norm(f.pivot) < EPS) {
        add(
          "zero_vector",
          `${fp}.pivot`,
          "il fulcro del cedente non può coincidere con l'asse della camma",
        );
      }
      const hasSnap = m.phases.some((ph) => ph.law === "snap");
      if (hasSnap && f.return === "positive") {
        add(
          "snap_requires_free_return",
          fp,
          "la legge snap richiede ritorno gravity o spring_external",
        );
      }
    }
  });

  // --- moti -----------------------------------------------------------------
  doc.motions.forEach((mo, i) => {
    const p = `motions[${i}]`;
    if ("mechanism_id" in mo.target) {
      checkMember(mo.target.mechanism_id, mo.target.member, `${p}.target`, mechanisms, add);
    } else {
      checkTransmissionMember(
        mo.target.transmission_id,
        mo.target.member,
        `${p}.target`,
        transmissions,
        add,
      );
    }
    const hasKeys = mo.keys !== undefined;
    const hasParams = mo.params !== undefined;
    if (hasKeys === hasParams) {
      add("motion_definition", p, "un moto va definito con keys oppure con params (uno dei due)");
    }
    mo.keys?.forEach((k, j) => {
      const prev = mo.keys?.[j - 1];
      if (prev && !(k.theta_deg > prev.theta_deg)) {
        add("motion_definition", `${p}.keys[${j}]`, "le chiavi devono avere theta_deg crescente");
      }
      const isPoint = Array.isArray(k.value);
      if (isPoint !== (mo.kind === "path")) {
        add(
          "motion_definition",
          `${p}.keys[${j}].value`,
          mo.kind === "path" ? "un moto path vuole punti [u, v]" : "valore scalare atteso",
        );
      }
    });
  });

  // --- parti ----------------------------------------------------------------
  doc.parts.forEach((part, i) => {
    const proxy = part.proxy;
    if (proxy.shape === "cylinder" && norm(proxy.axis) < EPS) {
      add("zero_vector", `parts[${i}].proxy.axis`, "asse del proxy nullo");
    }
    if (proxy.shape === "plane" && norm(proxy.normal) < EPS) {
      add("zero_vector", `parts[${i}].proxy.normal`, "normale del proxy nulla");
    }
    const p = `parts[${i}].attach`;
    const a = part.attach;
    if ("shaft_id" in a) needShaft(a.shaft_id, `${p}.shaft_id`);
    if ("mechanism_id" in a) checkMember(a.mechanism_id, a.member, p, mechanisms, add);
    if ("transmission_id" in a) {
      checkTransmissionMember(a.transmission_id, a.member, p, transmissions, add);
    }
  });

  // --- tolleranze, raccordi, provini ---------------------------------------
  doc.tolerances.overrides.forEach((o, i) => {
    if (!ids.has(o.target_id)) {
      add(
        "unknown_reference",
        `tolerances.overrides[${i}].target_id`,
        `elemento "${o.target_id}" inesistente`,
      );
    }
  });
  doc.fasteners.printable_retainers.forEach((r, i) => {
    const p = `fasteners.printable_retainers[${i}]`;
    const shaft = shafts.get(r.target_shaft_id);
    if (!shaft)
      add("unknown_reference", `${p}.target_shaft_id`, `albero "${r.target_shaft_id}" inesistente`);
    else if (shaft.material !== "printed") {
      add(
        "retainer_on_non_printed_shaft",
        p,
        `${r.kind} richiede un albero stampato (material: printed)`,
      );
    }
    if (r.kind === "d_shaft" && !(r.span[0] < r.span[1])) {
      add("invalid_range", `${p}.span`, "span[0] < span[1]");
    }
  });
  doc.calibration_tests.forEach((t, i) => {
    t.parameters.forEach((par, j) => {
      const selected = par.selected;
      if (selected !== null && !par.series.some((v) => Math.abs(v - selected) < 1e-9)) {
        add(
          "calibration_selected_not_in_series",
          `calibration_tests[${i}].parameters[${j}].selected`,
          `il valore scelto ${par.selected} non è nella serie`,
        );
      }
    });
  });

  const ov = doc.simulation_overrides;
  if (
    ov?.pressure_angle_warn_deg !== undefined &&
    ov?.pressure_angle_critical_deg !== undefined &&
    ov.pressure_angle_warn_deg > ov.pressure_angle_critical_deg
  ) {
    add(
      "invalid_range",
      "simulation_overrides",
      "pressure_angle_warn_deg deve essere minore o uguale a pressure_angle_critical_deg",
    );
  }

  return issues;
}

function checkCamPhases(
  phases: readonly CamPhase[],
  path: string,
  add: (code: IssueCode, path: string, message: string) => void,
) {
  const first = phases[0];
  const last = phases[phases.length - 1];
  if (first && first.from_deg !== 0)
    add("cam_phases_not_contiguous", `${path}[0]`, "la prima fase deve iniziare a 0°");
  if (last && last.to_deg !== 360) {
    add(
      "cam_phases_not_contiguous",
      `${path}[${phases.length - 1}]`,
      "l'ultima fase deve finire a 360°",
    );
  }
  phases.forEach((ph, j) => {
    const zeroSpanOk = ph.law === "snap";
    if (ph.to_deg < ph.from_deg || (ph.to_deg === ph.from_deg && !zeroSpanOk)) {
      add("cam_phases_not_contiguous", `${path}[${j}]`, "to_deg deve essere maggiore di from_deg");
    }
    const prev = phases[j - 1];
    if (prev && prev.to_deg !== ph.from_deg) {
      add("cam_phases_not_contiguous", `${path}[${j}]`, `buco o sovrapposizione a ${prev.to_deg}°`);
    }
    // Alzata iniziale della fase: quella della fase precedente (con ritorno da 360° a 0°).
    const prevWrap = phases[j === 0 ? phases.length - 1 : j - 1];
    if (prevWrap) {
      if (ph.law === "dwell" && Math.abs(ph.to_lift - prevWrap.to_lift) > EPS) {
        add(
          "cam_phase_lift",
          `${path}[${j}].to_lift`,
          `una fase dwell deve mantenere l'alzata della fase precedente (${prevWrap.to_lift})`,
        );
      }
      if ((ph.law === "drop" || ph.law === "snap") && !(ph.to_lift < prevWrap.to_lift - EPS)) {
        add(
          "cam_phase_lift",
          `${path}[${j}].to_lift`,
          `la legge ${ph.law} deve scendere sotto l'alzata precedente (${prevWrap.to_lift})`,
        );
      }
    }
  });
}

function checkTransmissionMember(
  transmissionId: string,
  member: string,
  path: string,
  transmissions: Map<string, Automa["transmissions"][number]>,
  add: (code: IssueCode, path: string, message: string) => void,
) {
  const t = transmissions.get(transmissionId);
  if (!t) add("unknown_reference", path, `trasmissione "${transmissionId}" inesistente`);
  else if (!TRANSMISSION_MEMBERS[t.kind]?.includes(member)) {
    add("invalid_member", path, `membro "${member}" non collegabile a ${t.kind}`);
  }
}

function checkMember(
  mechanismId: string,
  member: string,
  path: string,
  mechanisms: Map<string, Automa["mechanisms"][number]>,
  add: (code: IssueCode, path: string, message: string) => void,
) {
  const m = mechanisms.get(mechanismId);
  if (!m) {
    add("unknown_reference", `${path}.mechanism_id`, `meccanismo "${mechanismId}" inesistente`);
    return;
  }
  if (m.kind === "multi_phase_wave") {
    const match = WAVE_SEGMENT_RE.exec(member);
    if (!match || Number(match[1]) >= m.segment_count) {
      add(
        "invalid_member",
        `${path}.member`,
        `membro valido: segment_0 … segment_${m.segment_count - 1}`,
      );
    }
    return;
  }
  if (!MECHANISM_MEMBERS[m.kind]?.includes(member)) {
    add("invalid_member", `${path}.member`, `membro "${member}" non collegabile a ${m.kind}`);
  }
}
