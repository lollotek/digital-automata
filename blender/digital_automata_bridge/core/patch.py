"""Generatore puro (zero bpy) di proposte `automa.patch.json` (RFC 6902, D009, D018).

Confronta lo stato attuale degli oggetti di controllo e delle parti decorative in Blender
con il `manifest.json` e l'`automa.json` dell'ultima importazione, producendo un envelope
`patch_version: 1` contenente solo operazioni RFC 6902 sui percorsi ammessi da D009.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from .state import SceneObjectState, find_split_children

PATCH_VERSION = 1
DEFAULT_EPS_MM = 0.05
DEFAULT_EPS_DEG = 0.1
DEFAULT_EPS_SCALE = 1e-3


def _r3(x: float) -> float:
    return round(float(x), 3)


def _r3_vec(v: tuple[float, ...] | list[float]) -> list[float]:
    return [_r3(c) for c in v]


def _vec3_dist(a: tuple[float, ...] | list[float], b: tuple[float, ...] | list[float]) -> float:
    return math.sqrt(sum((float(x) - float(y)) ** 2 for x, y in zip(a, b, strict=False)))


def _vec3_dot(a: tuple[float, ...] | list[float], b: tuple[float, ...] | list[float]) -> float:
    return sum(float(x) * float(y) for x, y in zip(a, b, strict=False))


def _vec3_norm(v: tuple[float, ...] | list[float]) -> float:
    return math.sqrt(sum(float(x) ** 2 for x in v))


def _vec3_unit(v: tuple[float, ...] | list[float]) -> list[float]:
    n = _vec3_norm(v)
    if n < 1e-9:
        return [0.0, 0.0, 1.0]
    return [float(x) / n for x in v]


def _vec3_angle_deg(
    a: tuple[float, ...] | list[float], b: tuple[float, ...] | list[float]
) -> float:
    na = _vec3_norm(a)
    nb = _vec3_norm(b)
    if na < 1e-9 or nb < 1e-9:
        return 0.0
    cos_v = max(-1.0, min(1.0, _vec3_dot(a, b) / (na * nb)))
    return math.degrees(math.acos(cos_v))


def _sub3(a: tuple[float, ...] | list[float], b: tuple[float, ...] | list[float]) -> list[float]:
    return [float(a[i]) - float(b[i]) for i in range(3)]


@dataclass(frozen=True)
class ControlTransformState:
    """Stato attuale di un oggetto di controllo nella scena Blender (unità mm)."""

    automa_id: str
    control_kind: str
    target_id: str
    origin: tuple[float, float, float]
    u: tuple[float, float, float]
    v: tuple[float, float, float]
    w: tuple[float, float, float]
    scale: tuple[float, float, float] = (1.0, 1.0, 1.0)


@dataclass(frozen=True)
class NewDecorativePartState:
    """Nuova parte decorativa aggiunta in Blender e associata a un `attach` del progetto."""

    part_id: str
    attach: dict[str, Any]
    box_size: tuple[float, float, float]
    offset_in_attach: tuple[float, float, float]
    placement: str = "external"
    role: str = "shell"


def _resolve_pointer_base(ctrl: dict[str, Any], automa: dict[str, Any]) -> str | None:
    explicit = ctrl.get("json_pointer_base")
    if isinstance(explicit, str) and explicit.startswith("/"):
        return explicit

    kind = str(ctrl.get("control_kind", ""))
    target_id = str(ctrl.get("target_id", ""))
    if kind == "safe_zone":
        return "/mount/safe_zone"
    if kind == "forbidden_zone":
        for i, item in enumerate(automa.get("mount", {}).get("forbidden_zones", [])):
            if isinstance(item, dict) and item.get("id") == target_id:
                return f"/mount/forbidden_zones/{i}"
    elif kind == "exit_port":
        for i, item in enumerate(automa.get("mount", {}).get("exit_ports", [])):
            if isinstance(item, dict) and item.get("id") == target_id:
                return f"/mount/exit_ports/{i}"
    elif kind == "shaft_axis":
        for i, item in enumerate(automa.get("shafts", [])):
            if isinstance(item, dict) and item.get("id") == target_id:
                return f"/shafts/{i}"
    elif kind == "ground_pivot":
        for i, item in enumerate(automa.get("mechanisms", [])):
            if isinstance(item, dict) and item.get("id") == target_id:
                return f"/mechanisms/{i}"
    elif kind == "attach_frame":
        for i, item in enumerate(automa.get("parts", [])):
            if isinstance(item, dict) and item.get("id") == target_id:
                return f"/parts/{i}"
    return None


def build_automa_patch(
    manifest: dict[str, Any],
    automa: dict[str, Any],
    control_states: list[ControlTransformState],
    scene_object_states: list[SceneObjectState] | None = None,
    new_decorative_parts: list[NewDecorativePartState] | None = None,
    *,
    eps_mm: float = DEFAULT_EPS_MM,
    eps_deg: float = DEFAULT_EPS_DEG,
    generated_at: str | None = None,
) -> dict[str, Any]:
    """Confronta lo stato Blender con il manifest e produce `automa.patch.json` (v1)."""
    controls_by_id = {
        str(c["automa_id"]): c
        for c in manifest.get("controls", [])
        if isinstance(c, dict) and "automa_id" in c
    }
    operations: list[dict[str, Any]] = []
    warnings: list[str] = []
    op_counter = 0

    def push_op(
        *,
        op: str,
        path: str,
        value: Any,
        old_value: Any,
        category: str,
        summary: str,
        control_id: str | None = None,
    ) -> None:
        nonlocal op_counter
        entry: dict[str, Any] = {
            "id": f"op_{op_counter}_{category}",
            "op": op,
            "path": path,
            "value": value,
            "category": category,
            "summary": summary,
        }
        if old_value is not None:
            entry["old_value"] = old_value
        if control_id is not None:
            entry["control_id"] = control_id
        operations.append(entry)
        op_counter += 1

    # 1. Diff sugli oggetti di controllo (solo se modificati oltre tolleranza)
    for st in sorted(control_states, key=lambda s: s.automa_id):
        ctrl = controls_by_id.get(st.automa_id)
        if ctrl is None:
            continue
        base_ptr = _resolve_pointer_base(ctrl, automa)
        if not base_ptr:
            continue
        meta = ctrl.get("metadata", {}) if isinstance(ctrl.get("metadata"), dict) else {}
        ref_frame = ctrl.get("frame", {}) if isinstance(ctrl.get("frame"), dict) else {}
        ref_origin = ref_frame.get("origin", [0.0, 0.0, 0.0])
        ref_w = ref_frame.get("w", [0.0, 0.0, 1.0])
        sx, sy, sz = (abs(float(x)) for x in st.scale)
        scale_changed = (
            abs(sx - 1.0) > DEFAULT_EPS_SCALE
            or abs(sy - 1.0) > DEFAULT_EPS_SCALE
            or abs(sz - 1.0) > DEFAULT_EPS_SCALE
        )

        if st.control_kind in ("safe_zone", "forbidden_zone"):
            old_min = meta.get("min")
            old_max = meta.get("max")
            old_size = meta.get("size")
            if not (
                isinstance(old_min, list)
                and isinstance(old_max, list)
                and isinstance(old_size, list)
            ):
                continue
            pos_delta = _vec3_dist(st.origin, ref_origin)
            if pos_delta <= eps_mm and not scale_changed:
                continue
            half = [float(old_size[i]) * [sx, sy, sz][i] * 0.5 for i in range(3)]
            new_min = [_r3(st.origin[i] - half[i]) for i in range(3)]
            new_max = [_r3(st.origin[i] + half[i]) for i in range(3)]
            box_prefix = f"{base_ptr}/box" if st.control_kind == "forbidden_zone" else base_ptr
            if _vec3_dist(new_min, old_min) > eps_mm:
                push_op(
                    op="replace",
                    path=f"{box_prefix}/min",
                    value=new_min,
                    old_value=_r3_vec(old_min),
                    category=st.control_kind,
                    control_id=st.automa_id,
                    summary=f"Aggiorna limite minimo di {st.target_id}: {old_min} → {new_min} mm",
                )
            if _vec3_dist(new_max, old_max) > eps_mm:
                push_op(
                    op="replace",
                    path=f"{box_prefix}/max",
                    value=new_max,
                    old_value=_r3_vec(old_max),
                    category=st.control_kind,
                    control_id=st.automa_id,
                    summary=f"Aggiorna limite massimo di {st.target_id}: {old_max} → {new_max} mm",
                )
            continue

        if st.control_kind == "exit_port":
            pos_delta = _vec3_dist(st.origin, ref_origin)
            if pos_delta > eps_mm:
                new_pos = _r3_vec(st.origin)
                push_op(
                    op="replace",
                    path=f"{base_ptr}/position",
                    value=new_pos,
                    old_value=_r3_vec(ref_origin),
                    category="exit_port",
                    control_id=st.automa_id,
                    summary=f"Sposta apertura {st.target_id} di Δ={pos_delta:.2f} mm",
                )
            ang_delta = _vec3_angle_deg(st.w, ref_w)
            if ang_delta > eps_deg:
                new_axis = _r3_vec(_vec3_unit(st.w))
                raw_old_axis = meta.get("axis") if isinstance(meta.get("axis"), list) else ref_w
                push_op(
                    op="replace",
                    path=f"{base_ptr}/axis",
                    value=new_axis,
                    old_value=_r3_vec(raw_old_axis),
                    category="exit_port",
                    control_id=st.automa_id,
                    summary=f"Ruota asse apertura {st.target_id} di Δ={ang_delta:.1f}°",
                )
            if scale_changed:
                shape = meta.get("shape", "box")
                if shape == "cylinder":
                    old_r = float(meta.get("radius", 1.0))
                    old_l = float(meta.get("length", 1.0))
                    new_r = _r3(old_r * ((sx + sy) * 0.5))
                    new_l = _r3(old_l * sz)
                    if abs(new_r - old_r) > eps_mm:
                        push_op(
                            op="replace",
                            path=f"{base_ptr}/radius",
                            value=new_r,
                            old_value=_r3(old_r),
                            category="exit_port",
                            control_id=st.automa_id,
                            summary=(
                                f"Ridimensiona raggio apertura {st.target_id}: {old_r} → {new_r} mm"
                            ),
                        )
                    if abs(new_l - old_l) > eps_mm:
                        push_op(
                            op="replace",
                            path=f"{base_ptr}/length",
                            value=new_l,
                            old_value=_r3(old_l),
                            category="exit_port",
                            control_id=st.automa_id,
                            summary=(
                                f"Ridimensiona lunghezza apertura {st.target_id}: "
                                f"{old_l} → {new_l} mm"
                            ),
                        )
                elif isinstance(meta.get("size"), list) and len(meta["size"]) == 3:
                    old_s = [float(x) for x in meta["size"]]
                    new_s = [_r3(old_s[i] * [sx, sy, sz][i]) for i in range(3)]
                    if _vec3_dist(new_s, old_s) > eps_mm:
                        push_op(
                            op="replace",
                            path=f"{base_ptr}/size",
                            value=new_s,
                            old_value=_r3_vec(old_s),
                            category="exit_port",
                            control_id=st.automa_id,
                            summary=f"Ridimensiona apertura {st.target_id}: {old_s} → {new_s} mm",
                        )
            continue

        if st.control_kind == "shaft_axis":
            pos_delta = _vec3_dist(st.origin, ref_origin)
            if pos_delta > eps_mm:
                new_pos = _r3_vec(st.origin)
                push_op(
                    op="replace",
                    path=f"{base_ptr}/position",
                    value=new_pos,
                    old_value=_r3_vec(ref_origin),
                    category="shaft_axis",
                    control_id=st.automa_id,
                    summary=f"Sposta albero {st.target_id} di Δ={pos_delta:.2f} mm",
                )
            ang_delta = _vec3_angle_deg(st.w, ref_w)
            if ang_delta > eps_deg:
                new_axis = _r3_vec(_vec3_unit(st.w))
                raw_old_axis = meta.get("axis") if isinstance(meta.get("axis"), list) else ref_w
                push_op(
                    op="replace",
                    path=f"{base_ptr}/axis",
                    value=new_axis,
                    old_value=_r3_vec(raw_old_axis),
                    category="shaft_axis",
                    control_id=st.automa_id,
                    summary=f"Ruota asse albero {st.target_id} di Δ={ang_delta:.1f}°",
                )
            continue

        if st.control_kind == "ground_pivot":
            pos_delta = _vec3_dist(st.origin, ref_origin)
            if pos_delta <= eps_mm:
                continue
            plane = meta.get("plane") if isinstance(meta.get("plane"), dict) else None
            pivot_field = str(meta.get("pivot_field", "ground_pivot"))
            if plane:
                rel = _sub3(st.origin, plane["origin"])
                u_val = _r3(_vec3_dot(rel, plane["u"]))
                v_val = _r3(_vec3_dot(rel, plane["v"]))
                w_off = abs(_vec3_dot(rel, plane["w"]))
                if w_off > 0.5:
                    warnings.append(
                        f"{st.automa_id}: spostamento fuori piano di {w_off:.2f} mm "
                        "proiettato sul piano del meccanismo."
                    )
                pivot_meta_key = {
                    "ground_pivot": "ground_pivot_2d",
                    "lever_pivot": "lever_pivot_2d",
                    "follower/pivot": "pivot_2d",
                }.get(pivot_field, "ground_pivot_2d")
                old_2d = meta.get(pivot_meta_key)
                push_op(
                    op="replace",
                    path=f"{base_ptr}/{pivot_field}",
                    value=[u_val, v_val],
                    old_value=_r3_vec(old_2d) if isinstance(old_2d, list) else None,
                    category="ground_pivot",
                    control_id=st.automa_id,
                    summary=f"Sposta perno {st.target_id} nel piano: [{u_val}, {v_val}] mm",
                )
            continue

        if st.control_kind == "attach_frame":
            pos_delta = _vec3_dist(st.origin, ref_origin)
            if pos_delta <= eps_mm:
                continue
            old_offset = meta.get("proxy_offset", [0.0, 0.0, 0.0])
            if not isinstance(old_offset, list) or len(old_offset) != 3:
                old_offset = [0.0, 0.0, 0.0]
            delta_world = _sub3(st.origin, ref_origin)
            ref_u = ref_frame.get("u", [1.0, 0.0, 0.0])
            ref_v = ref_frame.get("v", [0.0, 1.0, 0.0])
            new_offset = [
                _r3(float(old_offset[0]) + _vec3_dot(delta_world, ref_u)),
                _r3(float(old_offset[1]) + _vec3_dot(delta_world, ref_v)),
                _r3(float(old_offset[2]) + _vec3_dot(delta_world, ref_w)),
            ]
            push_op(
                op="replace",
                path=f"{base_ptr}/proxy/offset",
                value=new_offset,
                old_value=_r3_vec(old_offset),
                category="attach_frame",
                control_id=st.automa_id,
                summary=f"Regola offset di {st.target_id}: {old_offset} → {new_offset} mm",
            )

    # 2. Sync metadati `locked_manual_edits` / `split` per parti esistenti
    if scene_object_states:
        parts_list = automa.get("parts", [])
        scene_by_id = {s.automa_id: s for s in scene_object_states if s.role != "control"}
        for p_idx, part in enumerate(parts_list):
            if not isinstance(part, dict) or "id" not in part:
                continue
            pid = str(part["id"])
            st_obj = scene_by_id.get(pid)
            if st_obj is None:
                continue
            blender_cfg = part.get("blender", {}) if isinstance(part.get("blender"), dict) else {}
            old_locked = bool(blender_cfg.get("locked_manual_edits", False))
            if st_obj.locked != old_locked:
                push_op(
                    op="replace",
                    path=f"/parts/{p_idx}/blender/locked_manual_edits",
                    value=bool(st_obj.locked),
                    old_value=old_locked,
                    category="part",
                    summary=(
                        f"Aggiorna blocco modifiche manuali di {pid}: "
                        f"{old_locked} → {st_obj.locked}"
                    ),
                )
            old_split = bool(blender_cfg.get("split", False))
            has_split = bool(find_split_children(pid, scene_object_states))
            if has_split and not old_split:
                push_op(
                    op="replace",
                    path=f"/parts/{p_idx}/blender/split",
                    value=True,
                    old_value=False,
                    category="part",
                    summary=f"Marca {pid} come sezionata (split) in Blender",
                )

    # 3. Nuove parti decorative aggiunte in Blender
    if new_decorative_parts:
        for np in new_decorative_parts:
            part_payload = {
                "id": np.part_id,
                "placement": np.placement,
                "attach": np.attach,
                "joint_type": "fixed",
                "proxy": {
                    "shape": "box",
                    "size": _r3_vec(np.box_size),
                    "anchor": "center",
                    "offset": _r3_vec(np.offset_in_attach),
                },
                "imported_mesh": None,
                "fabrication": {
                    "process": "fdm",
                    "exports": ["stl", "blender"],
                },
                "blender": {
                    "split": False,
                    "locked_manual_edits": True,
                    "role": np.role,
                },
            }
            push_op(
                op="add",
                path="/parts/-",
                value=part_payload,
                old_value=None,
                category="part",
                summary=f"Aggiunge nuova parte decorativa {np.part_id}",
            )

    ts = generated_at or datetime.now(UTC).isoformat().replace("+00:00", "Z")
    return {
        "patch_version": PATCH_VERSION,
        "project_name": str(manifest.get("project_name", automa.get("meta", {}).get("name", ""))),
        "base_schema_version": str(
            manifest.get("schema_version", automa.get("schema_version", "0.7.0"))
        ),
        "base_manifest_version": int(manifest.get("blender_manifest_version", 2)),
        "generated_at": ts,
        "source": "blender_bridge",
        "operations": operations,
        "warnings": warnings,
    }
