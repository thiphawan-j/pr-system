import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";

const dir = "node_modules/@fontsource/noto-sans-thai/files";
for (const face of ["thai-400", "latin-400", "thai-700", "latin-700"]) {
  const file = path.join(dir, `noto-sans-thai-${face}-normal.woff`);
  const output = path.join(".next/standalone", file);
  const [original, packaged] = await Promise.all([readFile(file), readFile(output)]);
  assert.ok(original.length > 0, `${file} is empty`);
  assert.ok(packaged.equals(original), `${output} differs from the installed font`);
}
console.log("All four purchase order PDF fonts are present in the standalone build.");
