"""Motore di diff e generazione del Report d'impatto alla reimportazione (M8, D009)."""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any

from .state import ObjectDecision, PreserveReason

EPS_MM = 1e-3
EPS_DEG = 1e-2
SHELL_COLLISION_CODES = frozenset({"mount_collision", "exit_port_violation", "safe_zone_violation"})


def _vec3_dist(a: list[float] | tuple[float, ...], b: list[float] | tuple[float, ...]) -> float:
    return math.sqrt(sum((float(x) - float(y)) ** 2 for x, y in zip(a, b, strict=False)))


def _vec3_angle_deg(
    a: list[float] | tuple[float, ...], b: list[float] | tuple[float, ...]
) -> float:
    na = math.sqrt(sum(float(x) ** 2 for x in a))
    nb = math.sqrt(sum(float(y) ** 2 for y in b))
    if na < 1e-9 or nb < 1e-9:
        return 0.0
    cos_val = sum(float(x) * float(y) for x, y in zip(a, b, strict=False)) / (na * nb)
    cos_clamped = max(-1.0, min(1.0, cos_val))
    return math.degrees(math.acos(cos_clamped))


@dataclass(frozen=True)
class MovedShaftImpact:
    shaft_id: str
    position_delta_mm: float
    axis_delta_deg: float
    span_changed: bool
    ratio_changed: bool


@dataclass(frozen=True)
class TransmissionImpact:
    transmission_id: str
    kind: str
    old_teeth: tuple[int, int | None]
    new_teeth: tuple[int, int | None]
    old_ratio: float | None
    new_ratio: float | None
    old_center_distance_mm: float | None
    new_center_distance_mm: float | None


@dataclass(frozen=True)
class MovedAttachmentImpact:
    part_id: str
    control_id: str
    delta_mm: float
    preserved: bool
    preserve_reason: PreserveReason | None = None


@dataclass(frozen=True)
class PreservedObjectImpact:
    automa_id: str
    reason: PreserveReason
    has_pending_changes: bool
    split_children: tuple[str, ...] = field(default_factory=tuple)


@dataclass(frozen=True)
class CollisionImpact:
    code: str
    target_id: str
    other_id: str | None
    theta_deg: float | None
    max_penetration_mm: float


@dataclass(frozen=True)
class ImpactReport:
    """Report strutturato prodotto dal bridge Blender a ogni import/reimport."""

    project_name: str
    is_initial_import: bool
    moved_shafts: tuple[MovedShaftImpact, ...]
    changed_transmissions: tuple[TransmissionImpact, ...]
    moved_attachments: tuple[MovedAttachmentImpact, ...]
    preserved_objects: tuple[PreservedObjectImpact, ...]
    updated_objects: tuple[str, ...]
    added_objects: tuple[str, ...]
    removed_objects: tuple[str, ...]
    new_shell_collisions: tuple[CollisionImpact, ...]
    resolved_collisions: tuple[CollisionImpact, ...]

    @property
    def has_impacts(self) -> bool:
        return bool(
            self.moved_shafts
            or self.changed_transmissions
            or self.moved_attachments
            or self.preserved_objects
            or self.new_shell_collisions
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "project_name": self.project_name,
            "is_initial_import": self.is_initial_import,
            "has_impacts": self.has_impacts,
            "moved_shafts": [
                {
                    "shaft_id": s.shaft_id,
                    "position_delta_mm": round(s.position_delta_mm, 3),
                    "axis_delta_deg": round(s.axis_delta_deg, 3),
                    "span_changed": s.span_changed,
                    "ratio_changed": s.ratio_changed,
                }
                for s in self.moved_shafts
            ],
            "changed_transmissions": [
                {
                    "transmission_id": t.transmission_id,
                    "kind": t.kind,
                    "old_teeth": list(t.old_teeth),
                    "new_teeth": list(t.new_teeth),
                    "old_ratio": t.old_ratio,
                    "new_ratio": t.new_ratio,
                    "old_center_distance_mm": t.old_center_distance_mm,
                    "new_center_distance_mm": t.new_center_distance_mm,
                }
                for t in self.changed_transmissions
            ],
            "moved_attachments": [
                {
                    "part_id": a.part_id,
                    "control_id": a.control_id,
                    "delta_mm": round(a.delta_mm, 3),
                    "preserved": a.preserved,
                    "preserve_reason": a.preserve_reason,
                }
                for a in self.moved_attachments
            ],
            "preserved_objects": [
                {
                    "automa_id": p.automa_id,
                    "reason": p.reason,
                    "has_pending_changes": p.has_pending_changes,
                    "split_children": list(p.split_children),
                }
                for p in self.preserved_objects
            ],
            "updated_objects": list(self.updated_objects),
            "added_objects": list(self.added_objects),
            "removed_objects": list(self.removed_objects),
            "new_shell_collisions": [
                {
                    "code": c.code,
                    "target_id": c.target_id,
                    "other_id": c.other_id,
                    "theta_deg": c.theta_deg,
                    "max_penetration_mm": c.max_penetration_mm,
                }
                for c in self.new_shell_collisions
            ],
            "resolved_collisions": [
                {
                    "code": c.code,
                    "target_id": c.target_id,
                    "other_id": c.other_id,
                    "theta_deg": c.theta_deg,
                    "max_penetration_mm": c.max_penetration_mm,
                }
                for c in self.resolved_collisions
            ],
        }

    def to_markdown(self) -> str:
        lines: list[str] = [f"# Report d'impatto — {self.project_name}", ""]
        if self.is_initial_import:
            lines.append(
                f"Importazione iniziale completata: **{len(self.added_objects)}** oggetti creati."
            )
            return "\n".join(lines)

        lines.append(
            f"- Aggiornati: **{len(self.updated_objects)}** | "
            f"Aggiunti: **{len(self.added_objects)}** | "
            f"Rimossi: **{len(self.removed_objects)}** | "
            f"Conservati (protetti): **{len(self.preserved_objects)}**"
        )

        if self.changed_transmissions:
            lines.extend(["", "## Trasmissioni e rapporti modificati"])
            for t in self.changed_transmissions:
                cd_info = ""
                if (
                    t.old_center_distance_mm is not None
                    and t.new_center_distance_mm is not None
                    and abs(t.old_center_distance_mm - t.new_center_distance_mm) > EPS_MM
                ):
                    cd_info = (
                        f", interasse {t.old_center_distance_mm:.2f} → "
                        f"{t.new_center_distance_mm:.2f} mm"
                    )
                lines.append(
                    f"- `{t.transmission_id}` ({t.kind}): "
                    f"denti {t.old_teeth} → {t.new_teeth}{cd_info}"
                )

        if self.moved_shafts:
            lines.extend(["", "## Assi spostati o modificati"])
            for s in self.moved_shafts:
                details = []
                if s.position_delta_mm > EPS_MM:
                    details.append(f"posizione Δ={s.position_delta_mm:.2f} mm")
                if s.axis_delta_deg > EPS_DEG:
                    details.append(f"orientamento Δ={s.axis_delta_deg:.2f}°")
                if s.span_changed:
                    details.append("estensione (span) cambiata")
                if s.ratio_changed:
                    details.append("rapporto cambiato")
                lines.append(f"- `{s.shaft_id}`: {', '.join(details)}")

        if self.moved_attachments:
            lines.extend(["", "## Punti di attacco spostati"])
            for a in self.moved_attachments:
                flag = " **[parte protetta/scolpita da verificare]**" if a.preserved else ""
                lines.append(f"- `{a.part_id}` ({a.control_id}): Δ={a.delta_mm:.2f} mm{flag}")

        if self.preserved_objects:
            lines.extend(["", "## Parti conservate (non sovrascritte)"])
            for p in self.preserved_objects:
                children = (
                    f" (pezzi split: {', '.join(p.split_children)})" if p.split_children else ""
                )
                pending = " — modifiche pendenti nel progetto" if p.has_pending_changes else ""
                lines.append(f"- `{p.automa_id}`: `{p.reason}`{children}{pending}")

        if self.new_shell_collisions:
            lines.extend(["", "## Nuove collisioni rilevate"])
            for c in self.new_shell_collisions:
                theta = f" a θ={c.theta_deg:.1f}°" if c.theta_deg is not None else ""
                other = f" con `{c.other_id}`" if c.other_id else ""
                lines.append(
                    f"- `{c.target_id}`{other}: `{c.code}`{theta} "
                    f"(penetrazione {c.max_penetration_mm:.2f} mm)"
                )

        if not self.has_impacts:
            lines.extend(["", "Nessun impatto strutturale rilevato."])

        return "\n".join(lines)


def _controls_by_id(manifest: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {
        str(c["automa_id"]): c
        for c in manifest.get("controls", [])
        if isinstance(c, dict) and "automa_id" in c
    }


def _transmissions_by_id(manifest: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {
        str(t["id"]): t
        for t in manifest.get("transmissions", [])
        if isinstance(t, dict) and "id" in t
    }


def _collision_key(ev: dict[str, Any]) -> tuple[str, str, str | None]:
    return (str(ev.get("code", "")), str(ev.get("target_id", "")), ev.get("other_id"))


def compute_impact_report(
    old_manifest: dict[str, Any] | None,
    new_manifest: dict[str, Any],
    decisions: dict[str, ObjectDecision],
) -> ImpactReport:
    """Calcola il `ImpactReport` confrontando vecchio e nuovo manifest + decisioni scena."""
    project_name = str(new_manifest.get("project_name", "automa"))
    updated = tuple(sorted(k for k, d in decisions.items() if d.action == "update"))
    added = tuple(sorted(k for k, d in decisions.items() if d.action == "create"))
    removed = tuple(sorted(k for k, d in decisions.items() if d.action == "remove"))
    preserved = tuple(
        PreservedObjectImpact(
            automa_id=d.automa_id,
            reason=d.preserve_reason or "locked_manual_edits",
            has_pending_changes=d.has_pending_changes,
            split_children=d.split_children,
        )
        for d in sorted(decisions.values(), key=lambda x: x.automa_id)
        if d.action == "preserve"
    )

    if old_manifest is None:
        return ImpactReport(
            project_name=project_name,
            is_initial_import=True,
            moved_shafts=(),
            changed_transmissions=(),
            moved_attachments=(),
            preserved_objects=preserved,
            updated_objects=updated,
            added_objects=added,
            removed_objects=removed,
            new_shell_collisions=(),
            resolved_collisions=(),
        )

    old_ctrls = _controls_by_id(old_manifest)
    new_ctrls = _controls_by_id(new_manifest)

    # 1. Assi spostati / modificati
    moved_shafts: list[MovedShaftImpact] = []
    for cid, nc in sorted(new_ctrls.items()):
        if nc.get("control_kind") != "shaft_axis":
            continue
        oc = old_ctrls.get(cid)
        if oc is None:
            continue
        o_meta = oc.get("metadata", {})
        n_meta = nc.get("metadata", {})
        pos_delta = _vec3_dist(o_meta.get("position", [0, 0, 0]), n_meta.get("position", [0, 0, 0]))
        axis_delta = _vec3_angle_deg(o_meta.get("axis", [1, 0, 0]), n_meta.get("axis", [1, 0, 0]))
        span_changed = o_meta.get("span") != n_meta.get("span")
        ratio_changed = (
            abs(float(o_meta.get("ratio", 0.0)) - float(n_meta.get("ratio", 0.0))) > 1e-6
        )
        if pos_delta > EPS_MM or axis_delta > EPS_DEG or span_changed or ratio_changed:
            moved_shafts.append(
                MovedShaftImpact(
                    shaft_id=str(nc.get("target_id", cid)),
                    position_delta_mm=pos_delta,
                    axis_delta_deg=axis_delta,
                    span_changed=span_changed,
                    ratio_changed=ratio_changed,
                )
            )

    # 2. Trasmissioni con rapporti / interassi cambiati
    old_txs = _transmissions_by_id(old_manifest)
    new_txs = _transmissions_by_id(new_manifest)
    changed_txs: list[TransmissionImpact] = []
    for tid, nt in sorted(new_txs.items()):
        ot = old_txs.get(tid)
        if ot is None:
            continue
        if ot.get("params_hash") == nt.get("params_hash"):
            continue
        changed_txs.append(
            TransmissionImpact(
                transmission_id=tid,
                kind=str(nt.get("kind", "")),
                old_teeth=(int(ot.get("teeth_driver", 0)), ot.get("teeth_driven")),
                new_teeth=(int(nt.get("teeth_driver", 0)), nt.get("teeth_driven")),
                old_ratio=ot.get("ratio"),
                new_ratio=nt.get("ratio"),
                old_center_distance_mm=ot.get("center_distance_mm"),
                new_center_distance_mm=nt.get("center_distance_mm"),
            )
        )

    # 3. Punti di attacco spostati
    moved_attachments: list[MovedAttachmentImpact] = []
    for cid, nc in sorted(new_ctrls.items()):
        if nc.get("control_kind") != "attach_frame":
            continue
        oc = old_ctrls.get(cid)
        if oc is None:
            continue
        o_orig = oc.get("frame", {}).get("origin", [0, 0, 0])
        n_orig = nc.get("frame", {}).get("origin", [0, 0, 0])
        delta = _vec3_dist(o_orig, n_orig)
        if delta > EPS_MM:
            part_id = str(nc.get("target_id", cid))
            dec = decisions.get(part_id)
            moved_attachments.append(
                MovedAttachmentImpact(
                    part_id=part_id,
                    control_id=cid,
                    delta_mm=delta,
                    preserved=bool(dec and dec.action == "preserve"),
                    preserve_reason=dec.preserve_reason if dec else None,
                )
            )

    # 4. Nuove collisioni (e collisioni risolte)
    old_events = [
        e for e in old_manifest.get("collisions", {}).get("items", []) if isinstance(e, dict)
    ]
    new_events = [
        e for e in new_manifest.get("collisions", {}).get("items", []) if isinstance(e, dict)
    ]
    old_keys = {_collision_key(e) for e in old_events}
    new_keys = {_collision_key(e) for e in new_events}

    new_collisions = tuple(
        CollisionImpact(
            code=str(e.get("code", "")),
            target_id=str(e.get("target_id", "")),
            other_id=e.get("other_id"),
            theta_deg=e.get("theta_deg"),
            max_penetration_mm=float(e.get("max_penetration_mm", 0.0)),
        )
        for e in new_events
        if _collision_key(e) not in old_keys and str(e.get("code", "")) in SHELL_COLLISION_CODES
    )
    resolved_collisions = tuple(
        CollisionImpact(
            code=str(e.get("code", "")),
            target_id=str(e.get("target_id", "")),
            other_id=e.get("other_id"),
            theta_deg=e.get("theta_deg"),
            max_penetration_mm=float(e.get("max_penetration_mm", 0.0)),
        )
        for e in old_events
        if _collision_key(e) not in new_keys and str(e.get("code", "")) in SHELL_COLLISION_CODES
    )

    return ImpactReport(
        project_name=project_name,
        is_initial_import=False,
        moved_shafts=tuple(moved_shafts),
        changed_transmissions=tuple(changed_txs),
        moved_attachments=tuple(moved_attachments),
        preserved_objects=preserved,
        updated_objects=updated,
        added_objects=added,
        removed_objects=removed,
        new_shell_collisions=new_collisions,
        resolved_collisions=resolved_collisions,
    )
