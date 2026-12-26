import { projectsOfScript } from "./project.js";

// Which tsconfigs a package's typecheck script holds a change to, over the scripts packages write.
test.each([
    ["bun check -p tsconfig.test.json", [["tsconfig.test.json", false]]],
    ["bun check", [["tsconfig.json", false]]],
    ["tsc --noEmit --project=tsconfig.build.json", [["tsconfig.build.json", false]]],
    ["astro check && bun check -p tsconfig.test.json", [["tsconfig.test.json", false]]],
    [
        "node guard.mjs vue-typecheck && vue-tsc --noEmit && vue-tsc --noEmit -p editor/tsconfig.json",
        [
            ["tsconfig.json", true],
            ["editor/tsconfig.json", true],
        ],
    ],
    [
        "node guard.mjs vue-typecheck && node with-slots.mjs 7 -- node --max-old-space-size=9216 ./node_modules/vue-tsc/bin/vue-tsc.js --noEmit -p tsconfig.app.json && node save.mjs",
        [["tsconfig.app.json", true]],
    ],
    ["echo no types here", []],
] as const)("%s", (script, projects) => {
    expect(projectsOfScript(script).map(({ project, vue }) => [project, vue])).toEqual(projects.map((pair) => [...pair]));
});
