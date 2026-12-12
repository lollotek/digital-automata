"""Modelli Pydantic v2 per l'IR di fabbricazione (`packages/fabrication/src/types.ts`)."""

from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

Vec2 = tuple[float, float]
Vec3 = tuple[float, float, float]

FabricationCategory = Literal[
    "gear",
    "bevel_gear",
    "rack",
    "cam",
    "cam_positive",
    "link",
    "shaft",
    "bushing",
    "panel",
    "template",
    "part",
    "calibration_test",
]

FabricationProcess = Literal["fdm", "resin", "laser_panels", "cnc", "commercial"]
ExportFormat = Literal["stl", "3mf", "step", "svg", "dxf", "blender"]


# Punti minimi per dente del contorno al tallone (due fianchi, testa e piede).
MIN_HEEL_POINTS_PER_TOOTH = 4


class BevelGearParamsIR(BaseModel):
    model_config = ConfigDict(extra="forbid")

    module: float = Field(gt=0)
    teeth: int = Field(ge=5)
    mating_teeth: int = Field(ge=5)
    pressure_angle_deg: float = Field(gt=0, le=45)
    pitch_angle_deg: float = Field(gt=0, lt=90)
    cone_distance_mm: float = Field(gt=0)
    heel_distance_mm: float = Field(gt=0)
    tip_radius_mm: float = Field(gt=0)
    face_width_mm: float = Field(gt=0)
    backlash_circular_mm: float = Field(ge=0)
    bore_diameter_mm: float = Field(gt=0)
    d_flat_depth_mm: float | None = Field(default=None, ge=0)
    # Contorno chiuso CCW dei denti al tallone sul cono posteriore, calcolato dal core TS
    # (`bevelHeelProfile3D`, D008): asse +Z verso il vertice, primitivo al tallone su z = 0.
    heel_profile_mm: list[Vec3] = Field(min_length=15)

    @model_validator(mode="after")
    def _heel_profile_per_tooth(self) -> BevelGearParamsIR:
        n = len(self.heel_profile_mm)
        # Almeno due fianchi, testa e piede per dente: con meno punti non è un profilo
        if n < MIN_HEEL_POINTS_PER_TOOTH * self.teeth or n % self.teeth != 0:
            raise ValueError(
                f"heel_profile_mm: {n} punti non validi per {self.teeth} denti "
                f"(servono un multiplo dei denti e almeno {MIN_HEEL_POINTS_PER_TOOTH} per dente)"
            )
        if max(z for _, _, z in self.heel_profile_mm) >= self.heel_distance_mm:
            raise ValueError("heel_profile_mm: punti oltre il vertice del cono primitivo")
        return self


class ExtrudeOpIR(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["extrude"]
    depth_mm: float = Field(gt=0)


class BossOpIR(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["boss"]
    outer: list[Vec2] = Field(min_length=3)
    height_mm: float = Field(gt=0)
    from_z_mm: float = Field(ge=0)


class PocketOpIR(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["pocket"]
    outer: list[Vec2] = Field(min_length=3)
    inner: list[Vec2] | None = None
    depth_mm: float = Field(gt=0)
    from_z_mm: float = Field(ge=0)


class GrooveOpIR(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["groove"]
    axial_offset_mm: float
    width_mm: float = Field(gt=0)
    depth_mm: float = Field(gt=0)


class DFlatOpIR(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["d_flat"]
    flat_depth_mm: float = Field(gt=0)
    span_offset_mm: tuple[float, float]


class MarkerOpIR(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["marker_emboss", "marker_notch"]
    label: str
    position: Vec2
    size_mm: float = Field(gt=0)
    depth_mm: float = Field(gt=0)


OperationIR = Annotated[
    ExtrudeOpIR | BossOpIR | PocketOpIR | GrooveOpIR | DFlatOpIR | MarkerOpIR,
    Field(discriminator="kind"),
]


class RigidFrame3D(BaseModel):
    model_config = ConfigDict(extra="ignore")

    origin: Vec3
    u: Vec3
    v: Vec3
    w: Vec3


class CrankshaftThrowIR(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1)
    span_offset_mm: tuple[float, float]
    radius_mm: float = Field(gt=0)
    phase_deg: float
    pin_diameter_mm: float = Field(gt=0)
    web_thickness_mm: float = Field(gt=0)


class CrankshaftParamsIR(BaseModel):
    model_config = ConfigDict(extra="forbid")

    diameter_mm: float = Field(gt=0)
    length_mm: float = Field(gt=0)
    throws: list[CrankshaftThrowIR] = Field(min_length=1)


class FabricationPartIR(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1)
    label: str = Field(min_length=1)
    category: FabricationCategory
    process: FabricationProcess
    exports: list[ExportFormat]
    params_hash: str
    thickness_mm: float = Field(gt=0)
    outer: list[Vec2] = Field(min_length=3)
    holes: list[list[Vec2]] = Field(default_factory=list)
    operations: list[OperationIR] = Field(default_factory=list)
    frame: RigidFrame3D | None = None
    bevel_params: BevelGearParamsIR | None = None
    crank_params: CrankshaftParamsIR | None = None
    note: str | None = None


class FabricationIR(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # 2: `bevel_params.heel_profile_mm` obbligatorio (D008).
    # 3: `crank_params` opzionale per alberi a gomiti stampati (M10).
    ir_version: Literal[2, 3]
    project_name: str
    schema_version: str
    parts: list[FabricationPartIR]
    warnings: list[str] = Field(default_factory=list)


class StepBundleRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ir: FabricationIR
    part_ids: list[str] | None = None


class BlenderBundleRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ir: FabricationIR
    manifest: dict[str, Any]
    automa: dict[str, Any]
    include_step: bool = False

    @model_validator(mode="after")
    def _validate_manifest_header(self) -> BlenderBundleRequest:
        if self.manifest.get("blender_manifest_version") not in (1, 2):
            raise ValueError("manifest.blender_manifest_version deve essere 1 o 2")
        if not isinstance(self.manifest.get("objects"), list):
            raise ValueError("manifest.objects deve essere una lista")
        if (
            not isinstance(self.manifest.get("project_name"), str)
            or not self.manifest["project_name"]
        ):
            raise ValueError("manifest.project_name è obbligatorio")
        return self
