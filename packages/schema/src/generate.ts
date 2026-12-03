/** Genera i JSON Schema in `packages/schema/generated/` (letti anche dal backend Python). */
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { jsonSchemas } from "./json-schema";

const outDir = fileURLToPath(new URL("../generated/", import.meta.url));
mkdirSync(outDir, { recursive: true });
for (const [file, schema] of Object.entries(jsonSchemas())) {
  writeFileSync(`${outDir}${file}`, `${JSON.stringify(schema, null, 2)}\n`);
  console.log(`scritto generated/${file}`);
}
