import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { fitMeshToProxy, parseReferenceMesh } from "./meshLoader";

const ASCII_STL_CUBE = `solid cube
facet normal 0 0 1
  outer loop
    vertex 0 0 10
    vertex 20 0 10
    vertex 20 10 10
  endloop
endfacet
facet normal 0 0 1
  outer loop
    vertex 0 0 10
    vertex 20 10 10
    vertex 0 10 10
  endloop
endfacet
facet normal 0 0 -1
  outer loop
    vertex 0 0 0
    vertex 20 10 0
    vertex 20 0 0
  endloop
endfacet
endsolid cube
`;

const SIMPLE_OBJ = `
v 0 0 0
v 10 0 0
v 10 20 0
v 0 0 5
f 1 2 3
f 1 2 4
`;

describe("meshLoader (STL/OBJ + fitMeshToProxy)", () => {
  it("carica STL ASCII e calcola il numero di triangoli", () => {
    const buf = new TextEncoder().encode(ASCII_STL_CUBE).buffer;
    const loaded = parseReferenceMesh(buf, "head.stl");
    expect(loaded.sourcePath).toBe("head.stl");
    expect(loaded.triangles).toBe(3);
    loaded.geometry.dispose();
  });

  it("carica OBJ e unisce le mesh", () => {
    const buf = new TextEncoder().encode(SIMPLE_OBJ).buffer;
    const loaded = parseReferenceMesh(buf, "shell.obj");
    expect(loaded.triangles).toBe(2);
    loaded.geometry.dispose();
  });

  it("rifiuta formati sconosciuti", () => {
    const buf = new TextEncoder().encode("hello").buffer;
    expect(() => parseReferenceMesh(buf, "model.ply")).toThrow(/non supportato/i);
  });

  it("fitMeshToProxy scala uniformemente sul proxy box preservando le proporzioni e gestendo anchor", () => {
    const buf = new TextEncoder().encode(ASCII_STL_CUBE).buffer;
    const loaded = parseReferenceMesh(buf, "head.stl");
    // Mesh originale: 20 × 10 × 10 → scala su box 40 × 40 × 40 => fattore 2 → 40 × 20 × 20
    const fittedCenter = fitMeshToProxy(
      loaded.geometry,
      { shape: "box", size: [40, 40, 40], anchor: "center", offset: [0, 0, 0] },
      true,
    );
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    fittedCenter.boundingBox?.getSize(size);
    fittedCenter.boundingBox?.getCenter(center);
    expect(size.x).toBeCloseTo(40, 4);
    expect(size.y).toBeCloseTo(20, 4);
    expect(size.z).toBeCloseTo(20, 4);
    expect(center.length()).toBeLessThan(1e-4);

    // Con anchor min_corner il centro si sposta a (+20, +20, +20)
    const fittedMin = fitMeshToProxy(
      loaded.geometry,
      { shape: "box", size: [40, 40, 40], anchor: "min_corner", offset: [0, 0, 0] },
      true,
    );
    fittedMin.boundingBox?.getCenter(center);
    expect(center.x).toBeCloseTo(20, 4);
    expect(center.y).toBeCloseTo(20, 4);
    expect(center.z).toBeCloseTo(20, 4);

    // Con scaleToProxy = false mantiene le dimensioni originali (20 × 10 × 10)
    const unscaled = fitMeshToProxy(
      loaded.geometry,
      { shape: "box", size: [40, 40, 40], anchor: "center", offset: [0, 0, 0] },
      false,
    );
    unscaled.boundingBox?.getSize(size);
    expect(size.x).toBeCloseTo(20, 4);
    expect(size.y).toBeCloseTo(10, 4);

    loaded.geometry.dispose();
    fittedCenter.dispose();
    fittedMin.dispose();
    unscaled.dispose();
  });
});
