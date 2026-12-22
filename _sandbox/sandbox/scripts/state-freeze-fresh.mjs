// Exits 0 when `write-state-shapes.ts --freeze` would write nothing, judged by the files the last certified freeze
// loaded (src/store/shapes/freeze-closure.ts), and 1 when it must run: the fixers ask this before they start it. Plain
// `node`, with the module's types stripped by node itself, so a land that touched none of them loads no document module.
import { dirname, join } from "node:path";
import { closureUnchanged } from "../src/store/shapes/freeze-closure.ts";

const packageDir = dirname(import.meta.dirname);
process.exit(closureUnchanged(join(packageDir, "../.."), packageDir) ? 0 : 1);
