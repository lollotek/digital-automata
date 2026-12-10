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
import { fitMeshToProxy } from "./meshLoader";
import { useImportedMeshes } from "./meshStore";
import {
  buildScene3D,
  createScene3DCache,
  fitView,
  fitZoom,
  type SceneItem3D,
  sceneBounds3D,
} from "./scene3d";

/** Versore isometrico (azimut 45°, elevazione ≈ 35,26°): vista da (+X, −Y, +Z) con Z in alto. */
const ISO_DIR = new THREE.Vector3(1, -1, 1).normalize();

/**
 * Camera ortografica con vista Home isometrica che inquadra esattamente la scena
 * (`fitView`, margine `HOME_FIT_MARGIN` per lato). Finché l'utente non ruota, sposta o
 * zooma, l'inquadratura si ricalcola anche quando il canvas cambia dimensione
 * (toggle 2D/3D, finestra); dopo un'interazione resta ferma fino al prossimo Home.
 */
function CameraRig({
  homeItems,
  projectKey,
  homeTrigger,
  hostRef,
}: {
  homeItems: readonly SceneItem3D[];
  projectKey: string;
  homeTrigger: number;
  hostRef: RefObject<HTMLElement | null>;
}) {
  const { camera, size, invalidate } = useThree();
  const controlsRef = useRef<ComponentRef<typeof OrbitControls>>(null);
  const itemsRef = useRef(homeItems);
  const sizeRef = useRef(size);
  /** `true` dopo che l'utente ha mosso la camera: il resize non reinquadra più. */
  const manualRef = useRef(false);
  itemsRef.current = homeItems;
  sizeRef.current = size;

  const applyHome = useCallback(() => {
    const items = itemsRef.current;
    const s = sizeRef.current;
    const ortho = camera as THREE.OrthographicCamera;
    const fit = fitView(items, [-ISO_DIR.x, -ISO_DIR.y, -ISO_DIR.z], [0, 0, 1]);
    const r = sceneBounds3D(items).radius;
    const dist = Math.max(r * 4, 200);
    const target = new THREE.Vector3(fit.target[0], fit.target[1], fit.target[2]);
    ortho.up.set(0, 0, 1);
    ortho.position.copy(target).addScaledVector(ISO_DIR, dist);
    ortho.near = -dist * 4;
    ortho.far = dist * 8;
    ortho.zoom = fitZoom(fit, Math.max(1, s.width), Math.max(1, s.height));
    ortho.lookAt(target);
    ortho.updateProjectionMatrix();
    if (controlsRef.current) {
      controlsRef.current.target.copy(target);
      controlsRef.current.update();
    }
    manualRef.current = false;
    const host = hostRef.current;
    if (host) {
      host.dataset.cameraFit = "home";
      host.dataset.cameraZoom = ortho.zoom.toFixed(3);
    }
    invalidate();
  }, [camera, invalidate, hostRef]);

  // Home al cambio di progetto o al clic esplicito sul pulsante Home
  // (mai durante modifiche dei parametri, scrub o esploso).
  useEffect(() => {
    if (projectKey.length >= 0 && homeTrigger >= 0) applyHome();
  }, [applyHome, projectKey, homeTrigger]);

  // Resize del canvas: reinquadra solo se la camera è ancora quella di Home.
  useEffect(() => {
    if (size.width > 0 && size.height > 0 && !manualRef.current) applyHome();
  }, [applyHome, size.width, size.height]);

  return (
    <OrbitControls
      ref={controlsRef}
      makeDefault
      enableDamping
      dampingFactor={0.08}
      screenSpacePanning
      onStart={() => {
        manualRef.current = true;
        const host = hostRef.current;
        if (host) host.dataset.cameraFit = "manual";
      }}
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
  const importedMeshes = useImportedMeshes((s) => s.meshes);
  const { invalidate } = useThree();

  // Cache profili 2D statici (ingranaggi, cremagliere, camme) calcolata una sola volta per report.
  const cache = useMemo(() => createScene3DCache(report), [report]);

  // Geometrie delle mesh importate e scalate sul rispettivo proxy (disposed su cambio).
  const fittedMeshes = useMemo(() => {
    const map = new Map<string, { geometry: THREE.BufferGeometry; key: string }>();
    for (const part of report.data?.parts ?? []) {
      if (!part.imported_mesh) continue;
      const loaded = importedMeshes[part.id];
      if (!loaded) continue;
      const scaleToProxy = part.imported_mesh.scale_to_proxy;
      const geo = fitMeshToProxy(loaded.geometry, part.proxy, scaleToProxy);
      const proxySig = JSON.stringify(part.proxy);
      map.set(part.id, {
        geometry: geo,
        key: `mesh:${part.id}:${loaded.sourcePath}:${loaded.triangles}:${scaleToProxy}:${proxySig}`,
      });
    }
    return map;
  }, [report.data?.parts, importedMeshes]);

  useEffect(() => {
    invalidate();
    return () => {
      for (const entry of fittedMeshes.values()) entry.geometry.dispose();
    };
  }, [fittedMeshes, invalidate]);

  const items = useMemo(
    () => buildScene3D(report, theta, { explode, showZones }, cache),
    [report, theta, explode, showZones, cache],
  );

  // Scena inquadrata da Home: a θ = 0 (non dipende dall'angolo corrente), con esploso
  // e zone come sono mostrati, così Home fa stare nel canvas quello che si vede.
  const homeItems = useMemo(
    () => buildScene3D(report, 0, { explode, showZones }, cache),
    [report, explode, showZones, cache],
  );

  const issuePaths = useMemo(() => {
    const paths = report.issues.map((d) => parsePath(d.path)).filter((p) => p.length > 0);
    // Per `part_collision`, `report.issues` porta solo il primo corpo: evidenzia anche `other_id`.
    const doc = report.data;
    const events = report.derived?.collisions.events;
    if (doc && events?.length) {
      const idToPath = new Map<string, Path>();
      for (let i = 0; i < doc.shafts.length; i++) {
        const s = doc.shafts[i];
        if (s) idToPath.set(s.id, ["shafts", i]);
      }
      for (let i = 0; i < doc.transmissions.length; i++) {
        const t = doc.transmissions[i];
        if (t) idToPath.set(t.id, ["transmissions", i]);
      }
      for (let i = 0; i < doc.mechanisms.length; i++) {
        const m = doc.mechanisms[i];
        if (m) idToPath.set(m.id, ["mechanisms", i]);
      }
      for (let i = 0; i < doc.parts.length; i++) {
        const p = doc.parts[i];
        if (p) idToPath.set(p.id, ["parts", i]);
      }
      for (const ev of events) {
        if (ev.code === "part_collision" && ev.other_id) {
          const otherPath = idToPath.get(ev.other_id);
          if (otherPath) paths.push(otherPath);
        }
      }
    }
    return paths;
  }, [report.issues, report.data, report.derived?.collisions.events]);

  const isSelected = (path: Path) =>
    selection !== null && (isPrefix(path, selection) || isPrefix(selection, path));
  const isAlarmed = (path: Path) => issuePaths.some((ip) => isPrefix(path, ip));

  return (
    <>
      <color attach="background" args={[viewport.colors.background]} />
      <RenderFrameTracker hostRef={hostRef} />
      <CameraRig
        homeItems={homeItems}
        projectKey={projectKey}
        homeTrigger={homeTrigger}
        hostRef={hostRef}
      />
      {items.map((item) => {
        const partId =
          item.key.startsWith("part:") && !item.key.endsWith(":link")
            ? item.key.slice("part:".length)
            : null;
        const fitted = partId ? fittedMeshes.get(partId) : undefined;
        if (fitted) {
          return (
            <group key={item.key}>
              <LineArtObject
                item={{ ...item, secondary: true }}
                viewport={viewport}
                selected={isSelected(item.path)}
                alarmed={isAlarmed(item.path)}
                onSelect={select}
              />
              <LineArtObject
                item={item}
                viewport={viewport}
                selected={isSelected(item.path)}
                alarmed={isAlarmed(item.path)}
                onSelect={select}
                customGeometry={fitted.geometry}
                customGeometryKey={fitted.key}
              />
            </group>
          );
        }
        return (
          <LineArtObject
            key={item.key}
            item={item}
            viewport={viewport}
            selected={isSelected(item.path)}
            alarmed={isAlarmed(item.path)}
            onSelect={select}
          />
        );
      })}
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
