import { type HiddenEdgeStyle, type Settings, Settings as SettingsSchema } from "@da/schema";
import { Settings2 } from "lucide-react";
import { type ChangeEvent, useEffect, useId, useRef, useState } from "react";
import { NumberField } from "@/components/NumberField";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { fits, type Schema, shapeOf } from "../project/schemaForm";
import { exportSettings, useSettings } from "./store";

export const HIDDEN_EDGE_LABELS: Record<HiddenEdgeStyle, string> = {
  dashed_translucent: "Tratteggiati semitrasparenti",
  dashed: "Tratteggiati",
  visible: "Visibili pieni",
  hidden: "Nascosti",
};

const COLOR_LABELS: Record<keyof Settings["viewport"]["colors"], string> = {
  background: "Sfondo",
  line: "Linee",
  secondary: "Linee secondarie",
  highlight: "Evidenziazione",
  alarm: "Allarmi",
};

type SimulationKey = keyof Settings["simulation"];
/** Schemi dei campi, per rifiutare subito i valori fuori intervallo (la bozza torna indietro). */
const SIMULATION_SCHEMAS = shapeOf(
  shapeOf(SettingsSchema as unknown as Schema).simulation as Schema,
) as Record<SimulationKey, Schema>;
const SIMULATION_FIELDS: { key: SimulationKey; label: string }[] = [
  { key: "base_step_deg", label: "Passo di campionamento (°)" },
  { key: "pressure_angle_warn_deg", label: "Angolo di pressione: avviso (°)" },
  { key: "pressure_angle_critical_deg", label: "Angolo di pressione: critico (°)" },
  { key: "transmission_angle_min_deg", label: "Angolo di trasmissione minimo (°)" },
  { key: "gravity_margin", label: "Margine sulla gravità (0–1)" },
  { key: "max_machine_period_deg", label: "Periodo macchina massimo (°)" },
];

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="grid gap-3 border-t border-rule pt-4 first:border-t-0 first:pt-0">
      <h3 className="text-sm font-medium text-ink">{title}</h3>
      {children}
    </section>
  );
}

function Row({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid grid-cols-[1fr_15rem] items-center gap-3">
      <Label htmlFor={htmlFor} className="font-normal text-ink-soft">
        {label}
      </Label>
      {children}
    </div>
  );
}

/**
 * Slider che mostra una bozza durante il trascinamento e salva le Impostazioni solo al rilascio
 * (o a ogni passo da tastiera), invece di persistere a ogni tick di `onValueChange`.
 */
function CommitSlider({
  value,
  onCommit,
  ...props
}: Omit<React.ComponentProps<typeof Slider>, "value" | "onValueChange" | "onValueCommit"> & {
  value: number;
  onCommit: (v: number) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <Slider
      {...props}
      value={[draft]}
      onValueChange={([v]) => setDraft(v ?? value)}
      onValueCommit={([v]) => {
        if (v !== undefined && v !== value) onCommit(v);
      }}
    />
  );
}

export function SettingsDialog() {
  const { settings, error, update, replace, reset } = useSettings();
  const fileInput = useRef<HTMLInputElement>(null);
  const id = useId();

  const onImport = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      replace(JSON.parse(await file.text()));
    } catch {
      replace(null);
    }
  };

  const vp = settings.viewport;

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" data-testid="open-settings">
          <Settings2 />
          Impostazioni
        </Button>
      </DialogTrigger>
      <DialogContent
        className="max-h-[85vh] overflow-y-auto sm:max-w-xl"
        onEscapeKeyDown={(e) => {
          // Esc su un campo con una bozza: annulla il campo, non chiude il dialog.
          if (document.activeElement?.hasAttribute("data-draft-pending")) e.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>Impostazioni</DialogTitle>
          <DialogDescription>
            Salvate in questo browser. Le soglie salvate in un progetto prevalgono su queste.
          </DialogDescription>
        </DialogHeader>

        {error && (
          <p
            role="alert"
            className="rounded-md border border-alarm/40 px-3 py-2 text-sm text-alarm"
          >
            {error}
          </p>
        )}

        <div className="grid gap-5">
          <Section title="Viewport">
            <Row label="Spigoli nascosti" htmlFor={`${id}-hidden`}>
              <Select
                value={vp.hidden_edges}
                onValueChange={(v) =>
                  update((s) => {
                    s.viewport.hidden_edges = v as HiddenEdgeStyle;
                  })
                }
              >
                <SelectTrigger id={`${id}-hidden`} className="w-full" data-testid="hidden-edges">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(HIDDEN_EDGE_LABELS).map(([value, label]) => (
                    <SelectItem key={value} value={value} data-testid={`hidden-edges-${value}`}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Row>
            <Row
              label={`Opacità spigoli nascosti (${Math.round(vp.hidden_edge_opacity * 100)}%)`}
              htmlFor={`${id}-opacity`}
            >
              <Slider
                id={`${id}-opacity`}
                min={0}
                max={1}
                step={0.05}
                value={[vp.hidden_edge_opacity]}
                onValueChange={([v]) =>
                  update((s) => {
                    s.viewport.hidden_edge_opacity = v ?? 0;
                  })
                }
              />
            </Row>
            <Row label="Spessore linee (px)" htmlFor={`${id}-width`}>
              <NumberField
                id={`${id}-width`}
                value={vp.line_width}
                isValid={(n) => n >= 0.5 && n <= 8}
                onCommit={(n) =>
                  update((s) => {
                    s.viewport.line_width = n;
                  })
                }
              />
            </Row>
            <Row label="Soglia angolo spigoli (°)" htmlFor={`${id}-threshold`}>
              <NumberField
                id={`${id}-threshold`}
                value={vp.edge_threshold_deg}
                isValid={(n) => n >= 1 && n <= 90}
                onCommit={(n) =>
                  update((s) => {
                    s.viewport.edge_threshold_deg = n;
                  })
                }
                data-testid="setting-edge_threshold_deg"
              />
            </Row>
            <Row
              label={`Esploso predefinito (${Math.round(vp.explode_default * 100)}%)`}
              htmlFor={`${id}-explode`}
            >
              <CommitSlider
                id={`${id}-explode`}
                min={0}
                max={1}
                step={0.05}
                value={vp.explode_default}
                onCommit={(v) =>
                  update((s) => {
                    s.viewport.explode_default = v;
                  })
                }
                data-testid="setting-explode_default"
              />
            </Row>
            {(Object.keys(COLOR_LABELS) as (keyof typeof COLOR_LABELS)[]).map((key) => (
              <Row
                key={key}
                label={`Colore: ${COLOR_LABELS[key].toLowerCase()}`}
                htmlFor={`${id}-${key}`}
              >
                <Input
                  id={`${id}-${key}`}
                  type="color"
                  className="h-8 p-1"
                  value={vp.colors[key]}
                  onChange={(e) =>
                    update((s) => {
                      s.viewport.colors[key] = e.target.value;
                    })
                  }
                />
              </Row>
            ))}
          </Section>

          <Section title="Simulazione">
            {SIMULATION_FIELDS.map(({ key, label }) => (
              <Row key={key} label={label} htmlFor={`${id}-${key}`}>
                <NumberField
                  id={`${id}-${key}`}
                  value={settings.simulation[key]}
                  isValid={(n) => fits(SIMULATION_SCHEMAS[key], n)}
                  onCommit={(n) =>
                    update((s) => {
                      s.simulation[key] = n;
                    })
                  }
                  data-testid={`setting-${key}`}
                />
              </Row>
            ))}
          </Section>

          <Section title="Generali">
            <Row label="Indirizzo del backend locale" htmlFor={`${id}-backend`}>
              <Input
                id={`${id}-backend`}
                type="url"
                defaultValue={settings.general.backend_url}
                key={settings.general.backend_url}
                onBlur={(e) =>
                  update((s) => {
                    s.general.backend_url = e.target.value;
                  })
                }
              />
            </Row>
          </Section>
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          <Button variant="ghost" onClick={reset} data-testid="reset-settings">
            Ripristina predefiniti
          </Button>
          <div className="flex gap-2">
            <input
              ref={fileInput}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={onImport}
              data-testid="import-settings"
            />
            <Button variant="outline" onClick={() => fileInput.current?.click()}>
              Importa
            </Button>
            <Button onClick={() => exportSettings(settings)} data-testid="export-settings">
              Esporta settings.json
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
