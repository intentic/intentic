import { plugin } from "bun";
import { readFileSync } from "node:fs";

// Preloaded into every trial (trial.ts), unbroken ones too. A property test draws new examples each time, so the same
// fault was noticed in one run and missed in the next. The library is told which ones to draw as it loads, in the file
// that keeps its settings, whichever version a package has.
const SETTINGS = /\/fast-check\/lib\/(?:fast-check|.*\/GlobalParameters)\.js$/u;
plugin({
    name: "test-worth-seed",
    setup(build) {
        build.onLoad({ filter: SETTINGS }, ({ path }) => {
            const source = readFileSync(path, "utf8");
            return { contents: source.includes("function configureGlobal(") ? `${source}\nconfigureGlobal({ seed: 1 });\n` : source, loader: "js" };
        });
    },
});
