import { z } from "zod";
import { Automa, SCHEMA_VERSION } from "./automa";
import { Settings } from "./settings";

/** JSON Schema (draft 2020-12) dei file del progetto, indicizzati per nome file. */
export function jsonSchemas(): Record<string, unknown> {
  return {
    "automa.schema.json": {
      ...z.toJSONSchema(Automa, { target: "draft-2020-12" }),
      $id: `https://github.com/lollotek/digital-automata/schema/automa-${SCHEMA_VERSION}.json`,
      title: "automa.json",
    },
    "settings.schema.json": {
      ...z.toJSONSchema(Settings, { target: "draft-2020-12" }),
      title: "settings.json",
    },
  };
}
