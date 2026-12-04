/**
 * Impostazioni utente (spec.md §3.7), salvate nel browser ed esportabili in `settings.json`.
 * Le soglie salvate in un progetto (`simulation_overrides`) prevalgono su queste.
 */
import { z } from "zod";

export const SETTINGS_VERSION = 1;

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, "colore esadecimale #rrggbb");

export const HiddenEdgeStyle = z.enum(["hidden", "dashed_translucent", "dashed", "visible"]);
export type HiddenEdgeStyle = z.infer<typeof HiddenEdgeStyle>;

export const Settings = z.strictObject({
  settings_version: z.literal(SETTINGS_VERSION),
  viewport: z.strictObject({
    hidden_edges: HiddenEdgeStyle,
    hidden_edge_opacity: z.number().min(0).max(1),
    line_width: z.number().min(0.5).max(8),
    edge_threshold_deg: z.number().min(1).max(90),
    explode_default: z.number().min(0).max(1),
    colors: z.strictObject({
      background: color,
      line: color,
      secondary: color,
      highlight: color,
      alarm: color,
    }),
  }),
  simulation: z
    .strictObject({
      base_step_deg: z.number().positive().max(90),
      pressure_angle_warn_deg: z.number().positive().max(90),
      pressure_angle_critical_deg: z.number().positive().max(90),
      transmission_angle_min_deg: z.number().positive().max(90),
      gravity_margin: z.number().min(0).max(1),
      max_machine_period_deg: z.number().min(360),
    })
    .refine((s) => s.pressure_angle_warn_deg <= s.pressure_angle_critical_deg, {
      path: ["pressure_angle_warn_deg"],
      message: "pressure_angle_warn_deg deve essere minore o uguale a pressure_angle_critical_deg",
    }),
  general: z.strictObject({
    language: z.enum(["it", "en"]),
    backend_url: z.url(),
  }),
});

export type Settings = z.infer<typeof Settings>;

export const DEFAULT_SETTINGS: Settings = {
  settings_version: SETTINGS_VERSION,
  viewport: {
    hidden_edges: "dashed_translucent",
    hidden_edge_opacity: 0.35,
    line_width: 1.5,
    edge_threshold_deg: 20,
    explode_default: 0,
    colors: {
      background: "#ffffff",
      line: "#1f2328",
      secondary: "#9aa1a9",
      highlight: "#2563eb",
      alarm: "#dc2626",
    },
  },
  simulation: {
    base_step_deg: 2,
    pressure_angle_warn_deg: 30,
    pressure_angle_critical_deg: 45,
    transmission_angle_min_deg: 40,
    gravity_margin: 0.5,
    max_machine_period_deg: 3600,
  },
  general: {
    language: "it",
    backend_url: "http://127.0.0.1:8765",
  },
};

/** Legge impostazioni salvate o importate; se non sono valide torna ai valori predefiniti. */
export function parseSettings(input: unknown): { settings: Settings; error: string | null } {
  const res = Settings.safeParse(input);
  if (res.success) return { settings: res.data, error: null };
  return {
    settings: DEFAULT_SETTINGS,
    error: res.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
  };
}
