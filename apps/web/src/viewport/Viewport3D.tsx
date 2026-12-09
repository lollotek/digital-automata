/**
 * Viewport 3D ortografica (Three.js / @react-three/fiber, docs/architecture.md §4):
 * orbita/pan/zoom, pulsante Home isometrica, stile minimalist line art con spigoli
 * nascosti da Impostazioni (D010), slider esploso, livelli `layer`, selezione e allarmi.
 */
import type { ProjectReport } from "@da/core";
import type { Settings } from "@da/schema";
import { OrbitControls } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Box, Home } from "lucide-react";
import {
  type ComponentRef,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import * as THREE from "three";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { isPrefix, type Path, parsePath } from "../project/paths";
import { useProject } from "../project/store";
import { HIDDEN_EDGE_LABELS } from "../settings/SettingsDialog";
import { useSettings } from "../settings/store";
import { useTimeline } from "../timeline/store";
import { LineArtObject } from "./LineArtObject";
import { type Bounds3D, buildScene3D, createScene3DCache, sceneBounds3D } from "./scene3d";

/** Versore isometrico (azimut 45°, elevazione ≈ 35,26°): vista da (+X, −Y, +Z) con Z in alto. */
const ISO_DIR = new THREE.Vector3(1, -1, 1).normalize();

function CameraRig({
  bounds,
  projectKey,
  homeTrigger,
}: {
  bounds: Bounds3D;
  projectKey: string;
  homeTrigger: number;
}) {
  const { camera, size, invalidate } = useThree();
  const controlsRef = useRef<ComponentRef<typeof OrbitControls>>(null);
  const boundsRef = useRef(bounds);
  const sizeRef = useRef(size);
  boundsRef.current = bounds;
  sizeRef.current = size;

  const applyHome = useCallback(() => {
    const b = boundsRef.current;
    const s = sizeRef.current;
    const ortho = camera as THREE.OrthographicCamera;
    const dist = Math.max(b.radius * 4, 200);
    const target = new THREE.Vector3(b.center[0], b.center[1], b.center[2]);
    ortho.up.set(0, 0, 1);
    ortho.position.copy(target).addScaledVector(ISO_DIR, dist);
    ortho.near = -dist * 4;
    ortho.far = dist * 8;
    const fit = Math.min(s.width, s.height) / Math.max(b.radius * 2.6, 1);
    ortho.zoom = Math.max(0.2, fit);
    ortho.lookAt(target);
    ortho.updateProjectionMatrix();
    if (controlsRef.current) {
      controlsRef.current.target.copy(target);
      controlsRef.current.update();
    }
    invalidate();
  }, [camera, invalidate]);

  // Torna in Home solo al cambio di progetto o al clic esplicito sul pulsante Home
  // (mai durante modifiche dei parametri o ridimensionamenti).
  useEffect(() => {
    if (projectKey.length >= 0 && homeTrigger >= 0) applyHome();
  }, [applyHome, projectKey, homeTrigger]);

  return (
    <OrbitControls
      ref={controlsRef}
      makeDefault
      enableDamping
      dampingFactor={0.08}
      screenSpacePanning
    />
  );
}

function RenderFrameTracker({ hostRef }: { hostRef: RefObject<HTMLElement | null> }) {
  const framesRef = useRef(0);
  useFrame(() => {
    framesRef.current += 1;
    const el = hostRef.current;
    if (el) el.dataset.renderFrames = String(framesRef.current);
  });
  return null;
}

function SceneContent({
  report,
  viewport,
  explode,
  showZones,
  projectKey,
  homeTrigger,
  hostRef,
}: {
  report: ProjectReport;
  viewport: Settings["viewport"];
  explode: number;
  showZones: boolean;
  projectKey: string;
  homeTrigger: number;
  hostRef: RefObject<HTMLElement | null>;
}) {
  const theta = useTimeline((s) => s.thetaDeg);
  const selection = useProject((s) => s.selection);
  const select = useProject((s) => s.select);

  // Cache profili 2D statici (ingranaggi, cremagliere, camme) calcolata una sola volta per report.
  const cache = useMemo(() => createScene3DCache(report), [report]);

  const items = useMemo(
    () => buildScene3D(report, theta, { explode, showZones }, cache),
    [report, theta, explode, showZones, cache],
  );

  // Ingombro calcolato a θ = 0 senza esploso così Home non dipende dall'angolo corrente.
  const homeBounds = useMemo(
    () => sceneBounds3D(buildScene3D(report, 0, { explode: 0, showZones: true }, cache)),
    [report, cache],
  );

  const issuePaths = useMemo(
    () => report.issues.map((d) => parsePath(d.path)).filter((p) => p.length > 0),
    [report.issues],
  );

  const isSelected = (path: Path) =>
    selection !== null && (isPrefix(path, selection) || isPrefix(selection, path));
  const isAlarmed = (path: Path) => issuePaths.some((ip) => isPrefix(path, ip));

  return (
    <>
      <color attach="background" args={[viewport.colors.background]} />
      <RenderFrameTracker hostRef={hostRef} />
      <CameraRig bounds={homeBounds} projectKey={projectKey} homeTrigger={homeTrigger} />
      {items.map((item) => (
        <LineArtObject
          key={item.key}
          item={item}
          viewport={viewport}
          selected={isSelected(item.path)}
          alarmed={isAlarmed(item.path)}
          onSelect={select}
        />
      ))}
    </>
  );
}

export function Viewport3D({ report }: { report: ProjectReport }) {
  const viewport = useSettings((s) => s.settings.viewport);
  const fileName = useProject((s) => s.file?.name ?? null);
  const projectKey = `${fileName ?? ""}:${report.data?.meta.name ?? ""}`;
  const [explode, setExplode] = useState(viewport.explode_default);
  const [showZones, setShowZones] = useState(true);
  const [homeTrigger, setHomeTrigger] = useState(0);
  const sectionRef = useRef<HTMLElement>(null);

  // Riallinea lo slider quando l'utente cambia explode_default nelle Impostazioni.
  useEffect(() => {
    setExplode(viewport.explode_default);
  }, [viewport.explode_default]);

  if (!report.data || !report.graph) {
    return (
      <p
        className="m-auto max-w-sm text-center text-sm text-ink-soft"
        data-testid="viewport3d-empty"
      >
        Il progetto non rispetta lo schema: correggi gli errori per vedere la viewport 3D.
      </p>
    );
  }

  return (
    <section
      ref={sectionRef}
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
      aria-label="Viewport 3D"
      data-testid="viewport-3d"
      data-hidden-edges={viewport.hidden_edges}
      data-edge-threshold={viewport.edge_threshold_deg}
      data-explode={explode.toFixed(2)}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule px-3 py-1.5 text-xs">
        <div className="flex items-center gap-2">
          <Button
            size="xs"
            variant="outline"
            onClick={() => setHomeTrigger((n) => n + 1)}
            title="Vista isometrica Home"
            data-testid="viewport-home"
          >
            <Home className="size-3.5" />
            Home
          </Button>
          <Button
            size="xs"
            variant={showZones ? "secondary" : "outline"}
            onClick={() => setShowZones((v) => !v)}
            aria-pressed={showZones}
            title="Mostra o nascondi zone sicure, vietate e aperture"
            data-testid="viewport-zones"
          >
            <Box className="size-3.5" />
            Zone
          </Button>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <div className="flex items-center gap-2 text-ink-soft">
            <span>Esploso</span>
            <Slider
              className="w-24"
              min={0}
              max={1}
              step={0.05}
              value={[explode]}
              onValueChange={([v]) => setExplode(v ?? 0)}
              aria-label="Esploso"
              data-testid="viewport-explode"
            />
            <span className="w-8 text-right tabular-nums text-ink">
              {Math.round(explode * 100)}%
            </span>
          </div>
          <span className="text-ink-soft" data-testid="viewport-hidden-style">
            {HIDDEN_EDGE_LABELS[viewport.hidden_edges]}
          </span>
        </div>
      </div>

      <div className="relative min-h-0 flex-1">
        <Canvas
          frameloop="demand"
          orthographic
          dpr={[1, 2]}
          gl={{ antialias: true, preserveDrawingBuffer: true }}
          camera={{ up: [0, 0, 1], position: [120, -120, 120], zoom: 3 }}
        >
          <SceneContent
            report={report}
            viewport={viewport}
            explode={explode}
            showZones={showZones}
            projectKey={projectKey}
            homeTrigger={homeTrigger}
            hostRef={sectionRef}
          />
        </Canvas>
      </div>
    </section>
  );
}
