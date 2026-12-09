/**
 * Oggetto 3D in stile minimalist isometric line art (docs/architecture.md §4, D010):
 * 1. superficie occludente opaca con colore di sfondo (`polygonOffset`, scrive profondità);
 *    le sole zone/parti secondarie sono semitrasparenti senza scrittura di profondità;
 * 2. spigoli visibili (`EdgesGeometry` + `LineSegments2`, spessore in pixel da Impostazioni);
 * 3. spigoli nascosti (`GreaterDepth`, stile `hidden` / `dashed_translucent` / `dashed` / `visible`).
 *
 * Geometrie e spigoli sono memoizzati su `item.geometryKey`: a ogni fotogramma `θ`
 * cambia solo la `Matrix4` di posa (nessuna ricostruzione GPU durante scrub o play).
 */
import type { Settings } from "@da/schema";
import { type ThreeEvent, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import type { Path } from "../project/paths";
import { curvedSilhouetteLocalSegments, type ItemGeometry3D, type SceneItem3D } from "./scene3d";

type ViewportSettings = Settings["viewport"];

/**
 * Lati della mesh di cilindri e tronchi di cono. Con 24 lati l'angolo fra facce adiacenti è 15°:
 * finché `edge_threshold_deg` resta sopra questo valore `EdgesGeometry` non disegna gli spigoli
 * delle facce laterali e il contorno lo dà solo la silhouette analitica
 * (`curvedSilhouetteLocalSegments`), che sta sul raggio esatto (sopra o appena fuori dalle facce).
 * Con una soglia ≤ 15° compaiono anche le generatrici della mesh.
 */
const CURVED_RADIAL_SEGMENTS = 24;

function buildBufferGeometry(g: ItemGeometry3D): THREE.BufferGeometry {
  switch (g.type) {
    case "box": {
      const [sx, sy, sz] = g.size;
      const geo = new THREE.BoxGeometry(sx, sy, sz);
      if (g.anchor === "min_corner") geo.translate(sx / 2, sy / 2, sz / 2);
      return geo;
    }
    case "cylinder": {
      const geo = new THREE.CylinderGeometry(g.radius, g.radius, g.height, CURVED_RADIAL_SEGMENTS);
      geo.rotateX(Math.PI / 2);
      return geo;
    }
    case "frustum": {
      const geo = new THREE.CylinderGeometry(
        g.radiusTop,
        g.radiusBottom,
        g.height,
        CURVED_RADIAL_SEGMENTS,
      );
      geo.rotateX(Math.PI / 2);
      return geo;
    }
    case "extrude": {
      if (g.profile.length < 3) return new THREE.BoxGeometry(0.1, 0.1, 0.1);
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const pt of g.profile) {
        if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
          return new THREE.BoxGeometry(0.1, 0.1, 0.1);
        }
        if (pt[0] < minX) minX = pt[0];
        if (pt[0] > maxX) maxX = pt[0];
        if (pt[1] < minY) minY = pt[1];
        if (pt[1] > maxY) maxY = pt[1];
      }
      if (maxX - minX < 1e-4 || maxY - minY < 1e-4) {
        return new THREE.BoxGeometry(0.1, 0.1, 0.1);
      }
      const shape = new THREE.Shape();
      g.profile.forEach((pt, idx) => {
        if (idx === 0) shape.moveTo(pt[0], pt[1]);
        else shape.lineTo(pt[0], pt[1]);
      });
      shape.closePath();
      const geo = new THREE.ExtrudeGeometry(shape, { depth: g.depth, bevelEnabled: false });
      geo.translate(0, 0, -g.depth / 2);
      return geo;
    }
    case "plane": {
      return new THREE.PlaneGeometry(g.size[0], g.size[1]);
    }
  }
}

export function LineArtObject({
  item,
  viewport,
  selected,
  alarmed,
  onSelect,
  customGeometry,
  customGeometryKey,
}: {
  item: SceneItem3D;
  viewport: ViewportSettings;
  selected: boolean;
  alarmed: boolean;
  onSelect: (path: Path) => void;
  /** Geometria personalizzata (es. mesh STL/OBJ importata e scalata sul proxy). */
  customGeometry?: THREE.BufferGeometry;
  customGeometryKey?: string;
}) {
  const { size, invalidate } = useThree();
  const geomRef = useRef(item.geometry);
  geomRef.current = item.geometry;
  const customGeomRef = useRef(customGeometry);
  customGeomRef.current = customGeometry;
  const frameRef = useRef(item.frame);
  frameRef.current = item.frame;
  const effectiveKey = customGeometryKey ?? item.geometryKey;
  const isCurved =
    !customGeometry && (item.geometry.type === "cylinder" || item.geometry.type === "frustum");
  const viewDirVec = useMemo(() => new THREE.Vector3(), []);
  const lastViewRef = useRef<{ dx: number; dy: number; dz: number; key: string } | null>(null);

  const matrix = useMemo(() => {
    const m = new THREE.Matrix4().makeBasis(
      new THREE.Vector3(item.frame.u[0], item.frame.u[1], item.frame.u[2]),
      new THREE.Vector3(item.frame.v[0], item.frame.v[1], item.frame.v[2]),
      new THREE.Vector3(item.frame.w[0], item.frame.w[1], item.frame.w[2]),
    );
    m.setPosition(item.frame.origin[0], item.frame.origin[1], item.frame.origin[2]);
    return m;
  }, [item.frame]);

  // Memoizzato sulla sola chiave strutturale: invariato durante scrub e riproduzione.
  const geometry = useMemo(() => {
    void effectiveKey;
    if (customGeomRef.current) return customGeomRef.current.clone();
    return buildBufferGeometry(geomRef.current);
  }, [effectiveKey]);
  useEffect(() => () => geometry.dispose(), [geometry]);

  const lineColor = alarmed
    ? viewport.colors.alarm
    : selected
      ? viewport.colors.highlight
      : item.secondary
        ? viewport.colors.secondary
        : viewport.colors.line;

  const lineWidth = selected || alarmed ? viewport.line_width * 1.4 : viewport.line_width;

  const edgeGeom = useMemo(() => {
    const edges = new THREE.EdgesGeometry(geometry, viewport.edge_threshold_deg);
    const pos = edges.attributes.position;
    const segGeom = new LineSegmentsGeometry();
    if (pos && pos.count > 0) {
      segGeom.setPositions(Array.from(pos.array));
    }
    edges.dispose();
    return segGeom;
  }, [geometry, viewport.edge_threshold_deg]);
  useEffect(() => () => edgeGeom.dispose(), [edgeGeom]);

  const visibleLines = useMemo(() => {
    const mat = new LineMaterial({
      color: new THREE.Color(lineColor).getHex(),
      linewidth: lineWidth,
      resolution: new THREE.Vector2(1, 1),
      dashed: Boolean(item.secondary),
      dashSize: 3,
      gapSize: 2,
      depthTest: true,
      depthFunc: THREE.LessEqualDepth,
      transparent: Boolean(item.secondary),
      opacity: item.secondary ? 0.65 : 1,
    });
    const obj = new LineSegments2(edgeGeom, mat);
    if (item.secondary) obj.computeLineDistances();
    obj.renderOrder = 1;
    return obj;
  }, [edgeGeom, lineColor, lineWidth, item.secondary]);

  useEffect(
    () => () => {
      visibleLines.material.dispose();
    },
    [visibleLines],
  );

  const showHidden = !item.secondary && viewport.hidden_edges !== "hidden";
  const hiddenLines = useMemo(() => {
    if (!showHidden) return null;
    const isDashed =
      viewport.hidden_edges === "dashed" || viewport.hidden_edges === "dashed_translucent";
    const isTranslucent = viewport.hidden_edges === "dashed_translucent";
    const mat = new LineMaterial({
      color: new THREE.Color(lineColor).getHex(),
      linewidth: Math.max(0.75, lineWidth * 0.85),
      resolution: new THREE.Vector2(1, 1),
      dashed: isDashed,
      dashSize: 3,
      gapSize: 2,
      depthTest: true,
      depthFunc: THREE.GreaterDepth,
      depthWrite: false,
      transparent: isTranslucent,
      opacity: isTranslucent ? viewport.hidden_edge_opacity : 1,
    });
    const obj = new LineSegments2(edgeGeom, mat);
    if (isDashed) obj.computeLineDistances();
    obj.renderOrder = 2;
    return obj;
  }, [
    showHidden,
    edgeGeom,
    lineColor,
    lineWidth,
    viewport.hidden_edges,
    viewport.hidden_edge_opacity,
  ]);

  useEffect(
    () => () => {
      hiddenLines?.material.dispose();
    },
    [hiddenLines],
  );

  // Pass di silhouette/contorno per cilindri e tronchi di cono (docs/architecture.md §4):
  // condivide i materiali di visibleLines/hiddenLines così rispetta tutti gli stili D010.
  const silGeom = useMemo(() => {
    if (!isCurved) return null;
    const g = new LineSegmentsGeometry();
    g.setPositions([0, 0, 0, 0, 0, 0]);
    return g;
  }, [isCurved]);
  useEffect(() => () => silGeom?.dispose(), [silGeom]);

  const silVisibleLines = useMemo(() => {
    if (!silGeom) return null;
    const obj = new LineSegments2(silGeom, visibleLines.material);
    obj.renderOrder = 1;
    obj.visible = false;
    return obj;
  }, [silGeom, visibleLines]);

  const silHiddenLines = useMemo(() => {
    if (!silGeom || !hiddenLines) return null;
    const obj = new LineSegments2(silGeom, hiddenLines.material);
    obj.renderOrder = 2;
    obj.visible = false;
    return obj;
  }, [silGeom, hiddenLines]);

  // Quando la geometria o i materiali cambiano, forza il ricalcolo della silhouette al prossimo frame.
  useEffect(() => {
    void item.geometryKey;
    void silVisibleLines;
    void silHiddenLines;
    lastViewRef.current = null;
  }, [item.geometryKey, silVisibleLines, silHiddenLines]);

  useFrame(({ camera }) => {
    if (!isCurved || !silGeom || !silVisibleLines) return;
    camera.getWorldDirection(viewDirVec);
    const f = frameRef.current;
    const dx = viewDirVec.x * f.u[0] + viewDirVec.y * f.u[1] + viewDirVec.z * f.u[2];
    const dy = viewDirVec.x * f.v[0] + viewDirVec.y * f.v[1] + viewDirVec.z * f.v[2];
    const dz = viewDirVec.x * f.w[0] + viewDirVec.y * f.w[1] + viewDirVec.z * f.w[2];
    const prev = lastViewRef.current;
    if (
      prev &&
      prev.key === item.geometryKey &&
      Math.abs(dx - prev.dx) + Math.abs(dy - prev.dy) + Math.abs(dz - prev.dz) < 1e-4
    ) {
      return;
    }
    lastViewRef.current = { dx, dy, dz, key: item.geometryKey };
    const segs = curvedSilhouetteLocalSegments(geomRef.current, f, [
      viewDirVec.x,
      viewDirVec.y,
      viewDirVec.z,
    ]);
    if (segs.length === 0) {
      silVisibleLines.visible = false;
      if (silHiddenLines) silHiddenLines.visible = false;
      return;
    }
    silGeom.setPositions(segs);
    silVisibleLines.visible = true;
    if (visibleLines.material.dashed) silVisibleLines.computeLineDistances();
    if (silHiddenLines) {
      silHiddenLines.visible = true;
      if (hiddenLines?.material.dashed) silHiddenLines.computeLineDistances();
    }
  });

  // Aggiorna la risoluzione dei LineMaterial sul resize senza ricrearli.
  useEffect(() => {
    const w = Math.max(1, size.width);
    const h = Math.max(1, size.height);
    visibleLines.material.resolution.set(w, h);
    hiddenLines?.material.resolution.set(w, h);
    invalidate();
  }, [visibleLines, hiddenLines, size.width, size.height, invalidate]);

  const handleClick = (ev: ThreeEvent<MouseEvent>) => {
    ev.stopPropagation();
    onSelect(item.path);
  };

  return (
    <group matrix={matrix} matrixAutoUpdate={false}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: mesh Three.js cliccabile via raycaster R3F */}
      <mesh geometry={geometry} onClick={handleClick} renderOrder={0}>
        {/* Superfici primarie sempre opache (depthWrite: true) anche in vista esplosa, così gli spigoli nascosti D010 restano corretti. */}
        <meshBasicMaterial
          color={viewport.colors.background}
          polygonOffset
          polygonOffsetFactor={1}
          polygonOffsetUnits={1}
          side={THREE.DoubleSide}
          transparent={Boolean(item.secondary)}
          opacity={item.secondary ? 0.08 : 1}
          depthWrite={!item.secondary}
        />
      </mesh>
      <primitive object={visibleLines} />
      {hiddenLines && <primitive object={hiddenLines} />}
      {silVisibleLines && <primitive object={silVisibleLines} />}
      {silHiddenLines && <primitive object={silHiddenLines} />}
    </group>
  );
}
