import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";

// Runs the generator in --check mode, a child process: src/ids/cameo-art.generated.ts must be what the art compiles to.
describe(`Cameo's compiled art`, () => {
    it(`is compiled from the art as the art stands`, () => {
        const script = join(packageRoot(import.meta.url), `scripts`, `write-cameo-art.mjs`);
        expect(() => execFileSync(process.execPath, [script, `--check`], { stdio: `pipe` })).not.toThrow();
    });

});
