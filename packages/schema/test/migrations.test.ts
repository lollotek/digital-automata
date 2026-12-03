import { describe, expect, it } from "vitest";
import { type Migration, migrate, SCHEMA_VERSION } from "../src";

const chain: Migration[] = [
  { from: "0.1.0", to: "0.2.0", up: (d) => ({ ...d, renamed: d.old_name, old_name: undefined }) },
  { from: "0.2.0", to: "0.3.0", up: (d) => ({ ...d, added: true }) },
];

describe("migrate", () => {
  it("lascia invariato un documento già alla versione corrente", () => {
    const res = migrate({ schema_version: SCHEMA_VERSION, a: 1 });
    expect(res).toEqual({
      ok: true,
      doc: { schema_version: SCHEMA_VERSION, a: 1 },
      version: SCHEMA_VERSION,
      from: null,
    });
  });

  it("applica le migrazioni in catena", () => {
    const res = migrate({ schema_version: "0.1.0", old_name: "x" }, chain, "0.3.0");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.version).toBe("0.3.0");
    expect(res.from).toBe("0.1.0");
    expect(res.doc).toMatchObject({ schema_version: "0.3.0", renamed: "x", added: true });
  });

  it("non modifica il documento originale", () => {
    const input = { schema_version: "0.1.0", old_name: "x" };
    migrate(input, chain, "0.3.0");
    expect(input).toEqual({ schema_version: "0.1.0", old_name: "x" });
  });

  it("rifiuta versioni senza migrazione", () => {
    const res = migrate({ schema_version: "0.4.0" });
    expect(res.ok).toBe(false);
  });

  it("rileva i cicli", () => {
    const loop: Migration[] = [
      { from: "1", to: "2", up: (d) => d },
      { from: "2", to: "1", up: (d) => d },
    ];
    expect(migrate({ schema_version: "1" }, loop, "3")).toMatchObject({ ok: false });
  });

  it.each([null, [], "x", 3, {}])("rifiuta input non validi: %j", (input) => {
    expect(migrate(input).ok).toBe(false);
  });
});
