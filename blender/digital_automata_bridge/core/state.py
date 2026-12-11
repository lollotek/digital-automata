"""Stato della scena Blender e pianificazione della reimportazione (lock, split, scultura)."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal

ObjectAction = Literal["create", "update", "unchanged", "preserve", "remove"]
PreserveReason = Literal["locked_manual_edits", "split_in_blender", "sculpted_or_edited"]


@dataclass(frozen=True)
class SceneObjectState:
    """Istantanea pura di un oggetto Blender gestito dal bridge."""

    name: str
    automa_id: str
    params_hash: str
    role: str
    locked: bool = False
    split_parent: str | None = None
    mesh_digest: str | None = None
    imported_mesh_digest: str | None = None


@dataclass(frozen=True)
class ObjectDecision:
    """Azione decisa per un `automa_id` durante la reimportazione."""

    automa_id: str
    action: ObjectAction
    role: str
    preserve_reason: PreserveReason | None = None
    has_pending_changes: bool = False
    split_children: tuple[str, ...] = field(default_factory=tuple)


def find_split_children(
    automa_id: str,
    scene_objects: list[SceneObjectState],
    known_manifest_ids: set[str],
) -> list[SceneObjectState]:
    """Trova i pezzi derivati dallo split in Blender di `automa_id`.

    Un oggetto è riconosciuto come figlio di uno split se:
    - porta esplicitamente `split_parent == automa_id`, oppure
    - il suo `automa_id` eredita quello del padre con suffisso (`<id>_*` o `<id>.*`)
      e non coincide con un altro ID dichiarato nel manifest (architecture.md §6.2).
    """
    prefix_under = f"{automa_id}_"
    prefix_dot = f"{automa_id}."
    children: list[SceneObjectState] = []
    for obj in scene_objects:
        if obj.automa_id == automa_id:
            continue
        if obj.split_parent == automa_id:
            children.append(obj)
            continue
        if obj.automa_id in known_manifest_ids:
            continue
        if obj.automa_id.startswith(prefix_under) or obj.automa_id.startswith(prefix_dot):
            children.append(obj)
    return children


def _is_sculpted_or_edited(obj: SceneObjectState) -> bool:
    return (
        obj.mesh_digest is not None
        and obj.imported_mesh_digest is not None
        and obj.mesh_digest != obj.imported_mesh_digest
    )


def plan_reimport(
    scene_objects: list[SceneObjectState],
    new_manifest: dict[str, Any],
    old_manifest: dict[str, Any] | None = None,
) -> dict[str, ObjectDecision]:
    """Calcola l'azione da eseguire su ogni oggetto alla reimportazione.

    Regole vincolanti (AGENTS.md regola 7, architecture.md §6.1):
    - Mai sovrascrivere parti marcate `locked_manual_edits: true` (nel manifest o in Blender).
    - Mai sovrascrivere parti già sezionate (`split` con figli in Blender) o scolpite.
    - Le parti meccaniche non bloccate con `params_hash` o `frame` variato si sostituiscono.
    """
    manifest_objects: list[dict[str, Any]] = [
        o for o in new_manifest.get("objects", []) if isinstance(o, dict)
    ]
    manifest_ids = {str(o["automa_id"]) for o in manifest_objects}
    old_by_id: dict[str, dict[str, Any]] = {}
    if old_manifest:
        for o in old_manifest.get("objects", []):
            if isinstance(o, dict) and "automa_id" in o:
                old_by_id[str(o["automa_id"])] = o

    existing_by_id: dict[str, SceneObjectState] = {}
    for obj in scene_objects:
        if obj.role != "control" and obj.automa_id not in existing_by_id:
            existing_by_id[obj.automa_id] = obj

    decisions: dict[str, ObjectDecision] = {}
    handled_children: set[str] = set()

    for m_obj in manifest_objects:
        aid = str(m_obj["automa_id"])
        role = str(m_obj.get("role", "mechanical"))
        new_hash = str(m_obj.get("params_hash", ""))
        blender_meta = m_obj.get("blender") if isinstance(m_obj.get("blender"), dict) else {}
        manifest_locked = bool(blender_meta.get("locked_manual_edits", False))

        existing = existing_by_id.get(aid)
        split_children = find_split_children(aid, scene_objects, manifest_ids)
        for ch in split_children:
            handled_children.add(ch.automa_id)

        old_obj = old_by_id.get(aid)
        frame_changed = old_obj is not None and old_obj.get("frame") != m_obj.get("frame")
        hash_changed = (existing is not None and existing.params_hash != new_hash) or (
            old_obj is not None and old_obj.get("params_hash") != new_hash
        )
        has_pending = bool(hash_changed or frame_changed)

        # Caso 1: figli di uno split presenti in Blender → la parte è stata sezionata, preservala!
        if split_children:
            decisions[aid] = ObjectDecision(
                automa_id=aid,
                action="preserve",
                role=role,
                preserve_reason="split_in_blender",
                has_pending_changes=has_pending,
                split_children=tuple(c.automa_id for c in split_children),
            )
            continue

        # Caso 2: nuovo oggetto non ancora presente in scena
        if existing is None:
            decisions[aid] = ObjectDecision(automa_id=aid, action="create", role=role)
            continue

        # Caso 3: bloccato da `locked_manual_edits` (manifest o flag locale in Blender)
        if manifest_locked or existing.locked:
            decisions[aid] = ObjectDecision(
                automa_id=aid,
                action="preserve",
                role=role,
                preserve_reason="locked_manual_edits",
                has_pending_changes=has_pending,
            )
            continue

        # Caso 4: mesh modificata / scolpita in Blender rispetto all'import originale
        if _is_sculpted_or_edited(existing):
            decisions[aid] = ObjectDecision(
                automa_id=aid,
                action="preserve",
                role=role,
                preserve_reason="sculpted_or_edited",
                has_pending_changes=has_pending,
            )
            continue

        # Caso 5: invariato vs da aggiornare
        if has_pending:
            decisions[aid] = ObjectDecision(
                automa_id=aid,
                action="update",
                role=role,
                has_pending_changes=True,
            )
        else:
            decisions[aid] = ObjectDecision(
                automa_id=aid,
                action="unchanged",
                role=role,
                has_pending_changes=False,
            )

    # Oggetti non più nel manifest (esclusi controlli e figli di uno split già protetti)
    for obj in scene_objects:
        if obj.role == "control":
            continue
        if obj.automa_id in manifest_ids or obj.automa_id in handled_children:
            continue
        if obj.locked or _is_sculpted_or_edited(obj):
            decisions[obj.automa_id] = ObjectDecision(
                automa_id=obj.automa_id,
                action="preserve",
                role=obj.role,
                preserve_reason="locked_manual_edits" if obj.locked else "sculpted_or_edited",
                has_pending_changes=True,
            )
        else:
            decisions[obj.automa_id] = ObjectDecision(
                automa_id=obj.automa_id,
                action="remove",
                role=obj.role,
            )

    return decisions
