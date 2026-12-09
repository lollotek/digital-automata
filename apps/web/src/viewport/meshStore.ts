/**
 * Store in memoria delle mesh di riferimento importate (STL/OBJ) per parte (`part.id`).
 * Le geometrie non vengono salvate in `automa.json` (che conserva solo `source_path` e `scale_to_proxy`).
 */
import { create } from "zustand";
import type { LoadedMesh } from "./meshLoader";

interface MeshState {
  meshes: Record<string, LoadedMesh>;
  setPartMesh: (partId: string, mesh: LoadedMesh) => void;
  removePartMesh: (partId: string) => void;
  clearMeshes: () => void;
}

export const useImportedMeshes = create<MeshState>((set) => ({
  meshes: {},
  setPartMesh: (partId, mesh) =>
    set((state) => {
      const prev = state.meshes[partId];
      if (prev && prev.geometry !== mesh.geometry) prev.geometry.dispose();
      return { meshes: { ...state.meshes, [partId]: mesh } };
    }),
  removePartMesh: (partId) =>
    set((state) => {
      const prev = state.meshes[partId];
      if (!prev) return state;
      prev.geometry.dispose();
      const next = { ...state.meshes };
      delete next[partId];
      return { meshes: next };
    }),
  clearMeshes: () =>
    set((state) => {
      for (const m of Object.values(state.meshes)) m.geometry.dispose();
      return { meshes: {} };
    }),
}));
