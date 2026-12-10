/**
 * Caricamento di mesh di riferimento STL/OBJ nel browser e adattamento al volume proxy
 * (docs/spec.md §3.5, docs/roadmap.md M4).
 */
import type { Part } from "@da/schema";
import * as THREE from "three";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

export interface LoadedMesh {
  readonly sourcePath: string;
  readonly geometry: THREE.BufferGeometry;
  readonly triangles: number;
}

/** Calcola il numero di triangoli di una `BufferGeometry`. */
export function triangleCountOf(geo: THREE.BufferGeometry): number {
  if (geo.index) return Math.floor(geo.index.count / 3);
  const pos = geo.getAttribute("position");
  return pos ? Math.floor(pos.count / 3) : 0;
}

/**
 * Parsing di un file STL (binario o ASCII) o OBJ in una singola `BufferGeometry` non indicizzata
 * pronta per il rendering line-art.
 */
export function parseReferenceMesh(buffer: ArrayBuffer, fileName: string): LoadedMesh {
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  let geo: THREE.BufferGeometry;

  if (ext === "stl") {
    const loader = new STLLoader();
    geo = loader.parse(buffer);
  } else if (ext === "obj") {
    const text = new TextDecoder().decode(buffer);
    const loader = new OBJLoader();
    const group = loader.parse(text);
    const parts: THREE.BufferGeometry[] = [];
    group.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.geometry instanceof THREE.BufferGeometry) {
        const g = obj.geometry.index ? obj.geometry.toNonIndexed() : obj.geometry.clone();
        obj.geometry.dispose();
        // Mantieni solo position per evitare conflitti di attributi durante il merge
        for (const attr of Object.keys(g.attributes)) {
          if (attr !== "position") g.deleteAttribute(attr);
        }
        parts.push(g);
      }
    });
    if (parts.length === 0) {
      throw new Error("Il file OBJ non contiene alcuna geometria valida.");
    }
    const merged =
      parts.length === 1 ? (parts[0] as THREE.BufferGeometry) : mergeGeometries(parts, false);
    if (!merged) {
      for (const p of parts) p.dispose();
      throw new Error("Impossibile unire le mesh contenute nel file OBJ.");
    }
    if (parts.length > 1) {
      for (const p of parts) p.dispose();
    }
    geo = merged;
  } else {
    throw new Error(`Formato mesh non supportato: "${ext || fileName}". Usa STL o OBJ.`);
  }

  const pos = geo.getAttribute("position");
  if (!pos || pos.count < 3) {
    geo.dispose();
    throw new Error("La mesh non contiene triangoli validi.");
  }
  geo.computeBoundingBox();
  geo.computeVertexNormals();
  return {
    sourcePath: fileName,
    geometry: geo,
    triangles: triangleCountOf(geo),
  };
}

/**
 * Clona `source` e la centra (e opzionalmente la scala uniformemente preservando le proporzioni)
 * per adattarla al volume `proxy` nello spazio locale dell'oggetto 3D (`LineArtObject`).
 */
export function fitMeshToProxy(
  source: THREE.BufferGeometry,
  proxy: Part["proxy"],
  scaleToProxy: boolean,
): THREE.BufferGeometry {
  const geo = source.clone();
  geo.computeBoundingBox();
  const bbox = geo.boundingBox;
  if (!bbox || bbox.isEmpty()) return geo;

  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  bbox.getSize(size);
  bbox.getCenter(center);

  // Centra la mesh sull'origine locale
  geo.translate(-center.x, -center.y, -center.z);

  if (scaleToProxy) {
    let targetX: number;
    let targetY: number;
    let targetZ: number;
    if (proxy.shape === "box") {
      [targetX, targetY, targetZ] = proxy.size;
    } else if (proxy.shape === "cylinder") {
      targetX = proxy.radius * 2;
      targetY = proxy.radius * 2;
      targetZ = proxy.height;
    } else {
      targetX = proxy.size[0];
      targetY = proxy.size[1];
      targetZ = Math.max(proxy.size[0], proxy.size[1]) * 0.1;
    }

    const candidates: number[] = [];
    if (size.x > 1e-6) candidates.push(targetX / size.x);
    if (size.y > 1e-6) candidates.push(targetY / size.y);
    if (size.z > 1e-6) candidates.push(targetZ / size.z);
    const s = candidates.length > 0 ? Math.min(...candidates) : 1;
    if (Number.isFinite(s) && s > 0) {
      geo.scale(s, s, s);
    }
  }

  // Per proxy box con anchor "min_corner", il centro della box locale è a (+sx/2, +sy/2, +sz/2)
  if (proxy.shape === "box" && proxy.anchor === "min_corner") {
    geo.translate(proxy.size[0] / 2, proxy.size[1] / 2, proxy.size[2] / 2);
  }

  geo.computeBoundingBox();
  geo.computeVertexNormals();
  return geo;
}
