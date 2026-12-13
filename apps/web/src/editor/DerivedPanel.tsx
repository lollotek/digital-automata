/**
 * Valori calcolati dal core per l'elemento selezionato (mai salvati nel progetto):
 * rapporti degli alberi, geometria delle ruote, Grashof e angolo di trasmissione,
 * scostamento dei moti. Per le coppie coniche propone la quota corretta della ruota.
 */
import { GRASHOF_LABELS, type ProjectReport, proposeBevelAxialPosition } from "@da/core";
import {
  applyCalibrationToTolerances,
  buildCalibrationTestIR,
  type CalibrationOverrideTarget,
  exportPartToStl,
  exportPartToSvg,
} from "@da/fabrication";
import type { Automa } from "@da/schema";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { saveExportFile } from "../project/files";
import type { ProjectDoc } from "../project/io";
import type { Path } from "../project/paths";
import { useProject } from "../project/store";
import { SynthesisDialog } from "../synthesis/SynthesisDialog";

const fmt = (x: number, digits = 2) =>
  (Math.round(x * 10 ** digits) / 10 ** digits).toLocaleString("it-IT", {
    maximumFractionDigits: digits,
  });
const STATUS: Record<string, string> = {
  ok: "ok",
  not_closing: "non si chiude",
  not_driven: "albero non mosso",
  disabled: "disattivato",
  pending: "verifica in M2",
  unavailable: "non valutabile",
};

function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="contents">
      <dt className="text-ink-soft">{label}</dt>
      <dd className="text-right tabular-nums text-ink">{children}</dd>
    </div>
  );
}

export function DerivedPanel({
  doc,
  report,
  path,
  onEdit,
}: {
  doc: ProjectDoc;
  report: ProjectReport;
  path: Path;
  onEdit: (path: Path, value: unknown) => void;
}) {
  const replaceDoc = useProject((s) => s.replaceDoc);
  const [overrideTargetId, setOverrideTargetId] = useState("");
  const [calibrationStatus, setCalibrationStatus] = useState<string | null>(null);
  const [overrideJoint, setOverrideJoint] =
    useState<CalibrationOverrideTarget["joint_type"]>("running_fit");
  const d = report.derived;
  const [section, index] = path;
  const item =
    typeof index === "number"
      ? ((doc[section as string] as { id?: string }[] | undefined)?.[index] ?? null)
      : null;
  const id = item?.id;
  const rows: ReactNode[] = [];
  let extra: ReactNode = null;

  if (section === "timeline" && d) {
    rows.push(
      <Item key="period" label="Periodo macchina">
        {d.machine_period_deg === null ? "non calcolabile" : `${d.machine_period_deg}°`}
      </Item>,
      <Item key="samples" label="Campioni collisioni">
        {d.collisions.samples_evaluated} ({fmt(d.collisions.min_step_deg, 2)}°–
        {fmt(d.collisions.max_step_deg, 2)}°)
      </Item>,
    );
  }
  if (section === "mount" && d) {
    const c = d.collisions;
    rows.push(
      <Item key="c-samples" label="Campioni valutati">
        {c.samples_evaluated} ({c.adaptive_refinements} raffinamenti)
      </Item>,
      <Item key="c-vol" label="Violazioni volume">
        {c.volume_violations}
      </Item>,
      <Item key="c-part" label="Collisioni parti">
        {c.part_collisions}
      </Item>,
    );
  }
  if (section === "parts" && d && id) {
    const evs = d.collisions.events.filter((e) => e.target_id === id || e.other_id === id);
    rows.push(
      <Item key="p-coll" label="Stato volumi/collisioni">
        {evs.length === 0 ? "nessuna interferenza" : `${evs.length} segnalazioni`}
      </Item>,
    );
  }
  if (section === "shafts" && d && id) {
    const s = d.shafts.find((x) => x.id === id);
    const shaftObj = (doc.shafts as { id?: string; crank_throws?: unknown[] }[] | undefined)?.find(
      (x) => x.id === id,
    );
    if (s) {
      if (s.mode === "oscillating") {
        rows.push(
          <Item key="mode" label="Modalità">
            oscillante
          </Item>,
          <Item key="src" label="Sorgente">
            {s.source ?? "driven_by"}
          </Item>,
          <Item key="arc" label="Escursione">
            {s.range_deg ? `${fmt(s.range_deg[0], 1)}° … ${fmt(s.range_deg[1], 1)}°` : "n/d"}
          </Item>,
          <Item key="via" label="Mosso da">
            {s.via ?? "diretto"}
          </Item>,
        );
      } else {
        rows.push(
          <Item key="r" label="Rapporto">
            {s.ratio}
          </Item>,
          <Item key="d" label="Verso">
            {s.direction}
          </Item>,
          <Item key="rpm" label="Giri/min">
            {fmt(s.rpm)}
          </Item>,
          <Item key="via" label="Mosso da">
            {s.via ?? "drive"}
          </Item>,
        );
      }
      if (shaftObj?.crank_throws && shaftObj.crank_throws.length > 0) {
        rows.push(
          <Item key="throws" label="Albero a gomiti">
            {shaftObj.crank_throws.length} gomiti
          </Item>,
        );
      }
    } else
      rows.push(
        <Item key="n" label="Stato">
          non mosso dal drive principale
        </Item>,
      );
  }
  if (section === "transmissions" && d && id) {
    const t = d.transmissions.find((x) => x.id === id);
    if (t) {
      if (t.kind === "rack_pinion") {
        rows.push(
          <Item key="p" label="Passo">
            {fmt(t.pitch, 3)} mm
          </Item>,
          <Item key="pl" label="Linea primitiva">
            {fmt(t.pitch_line_distance, 3)} mm
          </Item>,
          <Item key="ra" label="Raggio di testa">
            {fmt(t.tip_radius)} mm
          </Item>,
          <Item key="j" label="Gioco">
            {fmt(t.backlash_circular, 3)} mm
          </Item>,
        );
        if (t.total_travel !== null) {
          rows.push(
            <Item key="tr" label="Corsa sul periodo">
              {fmt(t.total_travel)} mm
            </Item>,
          );
        }
      } else {
        rows.push(
          <Item key="r" label="Rapporto">
            {t.ratio}
          </Item>,
        );
        if (t.kind === "spur_pair") {
          rows.push(
            <Item key="a" label="Interasse">
              {fmt(t.center_distance, 3)} mm
            </Item>,
            <Item key="aw" label="Angolo di lavoro">
              {fmt(t.working_pressure_angle_deg)}°
            </Item>,
            <Item key="ra" label="Raggi di testa">
              {t.tip_radius.map((r) => fmt(r)).join(" / ")} mm
            </Item>,
            <Item key="j" label="Gioco">
              {fmt(t.backlash_circular, 3)} mm
            </Item>,
          );
        } else {
          rows.push(
            <Item key="R" label="Generatrice">
              {fmt(t.cone_distance)} mm
            </Item>,
            <Item key="δ" label="Angoli primitivi">
              {t.pitch_angle_deg.map((x) => fmt(x)).join("° / ")}°
            </Item>,
          );
        }
      }
      rows.push(
        <Item key="ε" label="Ricoprimento">
          {fmt(t.contact_ratio, 3)}
        </Item>,
      );
    }
    // La proposta richiede un documento valido per lo schema.
    const proposed =
      report.data && (item as { kind?: string }).kind === "bevel_pair_90"
        ? proposeBevelAxialPosition(report.data, id)
        : null;
    const current = (item as { axial_position?: number } | null)?.axial_position;
    if (proposed !== null && current !== undefined && Math.abs(proposed - current) > 1e-9) {
      extra = (
        <div className="mt-2 flex items-center justify-between gap-2 rounded-md border border-highlight/40 px-2 py-1.5 text-xs">
          <span>
            Quota corretta della ruota motrice: <strong>{fmt(proposed, 3)} mm</strong>
          </span>
          <Button
            size="xs"
            variant="outline"
            onClick={() => onEdit([...path, "axial_position"], Math.round(proposed * 1e9) / 1e9)}
            data-testid="apply-bevel-position"
          >
            Applica
          </Button>
        </div>
      );
    }
  }
  if (section === "mechanisms" && d && id) {
    const m = d.mechanisms.find((x) => x.id === id);
    if (m) {
      rows.push(
        <Item key="s" label="Stato">
          {STATUS[m.status] ?? m.status}
        </Item>,
      );
      if (m.four_bar) {
        rows.push(
          <Item key="g" label="Grashof">
            {GRASHOF_LABELS[m.four_bar.class]}
          </Item>,
        );
        const mu = m.four_bar.transmission_angle_deg;
        if (mu) {
          rows.push(
            <Item key="mu" label="Angolo di trasmissione">
              {fmt(mu[0])}° – {fmt(mu[1])}°
            </Item>,
          );
        }
      }
      if (m.radial_cam) {
        rows.push(
          <Item key="pa" label="Angolo di pressione max">
            {fmt(m.radial_cam.max_pressure_angle_deg)}°
            {m.radial_cam.max_pressure_angle_theta_deg !== null
              ? ` a θ = ${fmt(m.radial_cam.max_pressure_angle_theta_deg, 1)}°`
              : ""}
          </Item>,
        );
        if (m.radial_cam.min_curvature_radius !== null) {
          rows.push(
            <Item key="rho" label="Raggio di curvatura min">
              {fmt(m.radial_cam.min_curvature_radius)} mm
            </Item>,
          );
        }
      }
      const grav = d.gravity.find((g) => g.mechanism_id === id);
      if (grav) {
        rows.push(
          <Item key="geff" label="Gravità utile">
            {fmt(grav.effective_gravity_mm_s2, 0)} mm/s²
          </Item>,
          <Item key="gacc" label="Accelerazione richiesta">
            {fmt(grav.required_accel_mm_s2, 1)} mm/s²
          </Item>,
          <Item key="grpm" label="Regime max manovella">
            {grav.max_rpm_crank === null
              ? "illimitato"
              : `${fmt(grav.max_rpm_crank, 1)} rpm (${fmt(grav.max_rpm_crank_with_margin ?? 0, 1)} con margine)`}
          </Item>,
        );
      }
      for (const [name, r] of Object.entries(m.members)) {
        rows.push(
          <Item key={name} label={`Escursione ${name}`}>
            {fmt(r.min)} … {fmt(r.max)} {r.unit === "deg" ? "°" : "mm"}
          </Item>,
        );
      }
    }
  }
  if (section === "motions" && d && id) {
    const m = d.motions.find((x) => x.id === id);
    if (m) {
      rows.push(
        <Item key="s" label="Stato">
          {STATUS[m.status] ?? m.status}
        </Item>,
      );
      const unit = m.unit === "deg" ? "°" : " mm";
      if (m.max_deviation !== null) {
        rows.push(
          <Item key="dev" label="Scostamento massimo">
            {fmt(m.max_deviation)}
            {unit} a θ = {fmt(m.theta_deg ?? 0, 1)}°
          </Item>,
        );
      }
      if (m.amplitude_desired !== null) {
        rows.push(
          <Item key="amp" label="Escursione voluta / ottenuta">
            {fmt(m.amplitude_desired)}
            {unit} / {fmt(m.amplitude_obtained ?? 0)}
            {unit}
          </Item>,
        );
      }
    }
    extra = (
      <div className="mt-2">
        <SynthesisDialog
          report={report}
          initialMotionId={id}
          triggerLabel="Sintetizza candidati…"
          triggerTestId={`synthesize-motion-${id}`}
        />
      </div>
    );
  }
  if (section === "calibration_tests" && report.data && id && typeof index === "number") {
    const testDoc = report.data.calibration_tests[index];
    if (testDoc) {
      const selectedCount = testDoc.parameters.filter((p) => p.selected !== null).length;
      for (const p of testDoc.parameters) {
        const curGlobal = report.data.tolerances.global[p.name];
        rows.push(
          <Item key={p.name} label={p.name}>
            {p.selected === null ? "nessuna scelta" : `${fmt(p.selected, 3)} mm`} (globale:{" "}
            {fmt(curGlobal, 3)})
          </Item>,
        );
      }
      // Si parte sempre dal documento corrente dello store (non da `report.data`, che è la
      // copia analizzata e normalizzata da Zod e può essere in ritardo rispetto all'ultima modifica).
      const currentDoc = () => useProject.getState().doc as unknown as Automa | null;
      const applyCalibration = () => {
        const cur = currentDoc();
        if (!cur) return;
        const { doc: updatedDoc, updated } = applyCalibrationToTolerances(cur, testDoc.id);
        if (updated.length === 0) return;
        replaceDoc(updatedDoc as unknown as ProjectDoc);
        setCalibrationStatus(
          `Tolleranze globali aggiornate: ${updated.map((u) => u.name).join(", ")}`,
        );
      };
      const overrideTargets = [
        ...report.data.shafts.map((s) => s.id),
        ...report.data.transmissions.map((t) => t.id),
        ...report.data.mechanisms.map((m) => m.id),
        ...report.data.parts.map((p) => p.id),
      ];
      const activeTarget = overrideTargetId || overrideTargets[0] || "";
      const applyCalibrationOverride = () => {
        const cur = currentDoc();
        if (!cur || !activeTarget) return;
        const {
          doc: updatedDoc,
          updated,
          skipped,
        } = applyCalibrationToTolerances(cur, testDoc.id, {
          target_id: activeTarget,
          joint_type: overrideJoint,
        });
        const skippedText =
          skipped.length > 0 ? ` (non pertinenti a ${overrideJoint}: ${skipped.join(", ")})` : "";
        if (updated.length === 0) {
          setCalibrationStatus(
            `Nessun parametro del provino riguarda ${overrideJoint}${skippedText}`,
          );
          return;
        }
        replaceDoc(updatedDoc as unknown as ProjectDoc);
        setCalibrationStatus(
          `Override ${activeTarget}/${overrideJoint}: ${updated.map((u) => u.name).join(", ")}${skippedText}`,
        );
      };
      const exportTestSvg = async () => {
        const part = buildCalibrationTestIR(testDoc);
        await saveExportFile(
          exportPartToSvg(part),
          `${part.id}.svg`,
          "image/svg+xml",
          "Provino SVG 1:1",
          ".svg",
        );
      };
      const exportTestStl = async () => {
        const part = buildCalibrationTestIR(testDoc);
        const res = await exportPartToStl(part);
        await saveExportFile(res.stl, `${part.id}.stl`, "model/stl", "Provino STL", ".stl");
      };
      extra = (
        <div className="mt-2 grid gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="xs"
              variant="secondary"
              disabled={selectedCount === 0}
              onClick={applyCalibration}
              data-testid="apply-calibration"
            >
              Applica alle tolleranze globali
            </Button>
            <Button
              size="xs"
              variant="outline"
              onClick={() => void exportTestSvg()}
              data-testid="export-calibration-svg"
            >
              SVG provino
            </Button>
            <Button
              size="xs"
              variant="outline"
              onClick={() => void exportTestStl()}
              data-testid="export-calibration-stl"
            >
              STL provino
            </Button>
          </div>
          {overrideTargets.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 border-t border-rule pt-2 text-xs">
              <select
                aria-label="Elemento per override tolleranza"
                value={activeTarget}
                onChange={(e) => setOverrideTargetId(e.target.value)}
                className="h-7 rounded border border-input bg-transparent px-1.5 text-xs"
                data-testid="calibration-override-target"
              >
                {overrideTargets.map((tid) => (
                  <option key={tid} value={tid}>
                    {tid}
                  </option>
                ))}
              </select>
              <select
                aria-label="Tipo giunto per override"
                value={overrideJoint}
                onChange={(e) =>
                  setOverrideJoint(e.target.value as CalibrationOverrideTarget["joint_type"])
                }
                className="h-7 rounded border border-input bg-transparent px-1.5 text-xs"
                data-testid="calibration-override-joint"
              >
                <option value="running_fit">running_fit</option>
                <option value="sliding_fit">sliding_fit</option>
                <option value="press_fit">press_fit</option>
                <option value="gear_mesh">gear_mesh</option>
                <option value="fixed">fixed</option>
              </select>
              <Button
                size="xs"
                variant="outline"
                disabled={selectedCount === 0 || !activeTarget}
                onClick={applyCalibrationOverride}
                data-testid="apply-calibration-override"
              >
                Applica override
              </Button>
            </div>
          )}
          {calibrationStatus && (
            <p role="status" className="text-xs text-ink-soft" data-testid="calibration-status">
              {calibrationStatus}
            </p>
          )}
        </div>
      );
    }
  }

  if (rows.length === 0 && !extra) return null;
  return (
    <section
      className="grid gap-1 rounded-md bg-muted/50 p-2"
      aria-label="Valori calcolati"
      data-testid="derived"
    >
      <h3 className="text-xs font-medium uppercase tracking-wide text-ink-soft">
        Valori calcolati
      </h3>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-sm">{rows}</dl>
      {extra}
    </section>
  );
}
