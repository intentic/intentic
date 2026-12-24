// node --import …/own-files.mjs ./node_modules/vue-tsc/bin/vue-tsc.js --noEmit --incremental false --tsBuildInfoFile null
// From a Vue package: its vue-tsc, reporting on the files the tsconfig includes and not on what they import, which the
// package owning it checks itself. With build info on, tsc asks for its diagnostics another way and checks everything.
import { createRequire } from "node:module";

const vueTsc = createRequire(`${process.cwd()}/package.json`).resolve("vue-tsc");
const volar = createRequire(vueTsc)("@volar/typescript/lib/node/proxyCreateProgram");
const { proxyCreateProgram } = volar;

volar.proxyCreateProgram = (...args) =>
    new Proxy(proxyCreateProgram(...args), {
        apply: (create, self, callArgs) => {
            const program = Reflect.apply(create, self, callArgs);
            const check = program.getSemanticDiagnostics;
            const roots = new Set(program.getRootFileNames());
            const own = program.getSourceFiles().filter(({ fileName }) => roots.has(fileName));
            if (own.length === 0) {
                throw new Error("own-files: the program holds none of the files its tsconfig includes, so nothing would be checked");
            }
            program.getSemanticDiagnostics = (file, cancel) => (file === undefined ? own : [file]).flatMap((one) => check(one, cancel));
            return program;
        },
    });
