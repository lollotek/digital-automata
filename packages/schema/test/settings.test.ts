import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, parseSettings, Settings } from "../src";

describe("impostazioni", () => {
  it("i valori predefiniti rispettano lo schema", () => {
    expect(Settings.safeParse(DEFAULT_SETTINGS).success).toBe(true);
  });

  it("linee nascoste semitrasparenti tratteggiate di default (D010)", () => {
    expect(DEFAULT_SETTINGS.viewport.hidden_edges).toBe("dashed_translucent");
  });

  it("un file non valido torna ai predefiniti con un messaggio", () => {
    const res = parseSettings({ ...DEFAULT_SETTINGS, viewport: { hidden_edges: "boh" } });
    expect(res.settings).toEqual(DEFAULT_SETTINGS);
    expect(res.error).toBeTruthy();
  });

  it("un file valido viene letto così com'è", () => {
    const custom = structuredClone(DEFAULT_SETTINGS);
    custom.viewport.hidden_edges = "hidden";
    expect(parseSettings(custom)).toEqual({ settings: custom, error: null });
  });
});
