import { isTooling, readUsedPackageGraph } from "./package-usage.js";
import { pkg, scaffold, workspaceYaml } from "./scaffold.testing.js";

const deps = (...names: string[]): Record<string, string> => Object.fromEntries(names.map((name) => [name, "workspace:*"]));
const packages = (...names: string[]): Record<string, string> =>
    Object.fromEntries(names.map((name) => [`libs/${name}/package.json`, pkg(`@s/${name}`)]));

const usageIn = async (files: Record<string, string>): Promise<Record<string, string | undefined>> => {
    const { edges } = await readUsedPackageGraph(await scaffold(files));
    return Object.fromEntries(edges.map(({ from, to, usage }) => [`${from}>${to}`.replaceAll("@s/", ""), usage]));
};

test("each declared edge says what the dependent's own files do with it, the strongest use winning", async () => {
    expect(
        await usageIn({
            "pnpm-workspace.yaml": workspaceYaml("libs/*", "web", "docs"),
            "web/package.json": pkg("@s/web", {
                dependencies: deps(
                    "@s/code",
                    "@s/types",
                    "@s/tested",
                    "@s/packed",
                    "@s/unused",
                    "@s/css",
                    "@s/spawned",
                    "@s/tooled",
                    "@s/both",
                    "@s/docs",
                ),
                devDependencies: deps("@s/runner", "@s/configured"),
                scripts: { test: "suite-run" },
            }),
            "web/src/main.ts": `import type { T } from "@s/types";\nimport { a } from "@s/code/sub";\nimport type { U } from "@s/code";\n`,
            // Code that names a sibling in a string rather than an import.
            "web/src/spawn.ts": `spawn(require.resolve("@s/spawned/bin"), ["@s/types"]);\n`,
            "web/src/main.test.ts": `import { t } from "@s/tested";\n`,
            "web/Dockerfile": `COPY libs/packed/dist /srv/packed\n`,
            "web/src/styles.css": `@import "../../libs/css/house.css";\n`,
            "web/vite.config.ts": `import { plugin } from "@s/configured";\n`,
            "web/tsconfig.build.json": `{ "references": [{ "path": "../libs/tooled" }, { "path": "../libs/both" }] }\n`,
            "web/deploy.yaml": `copy: libs/both\n`,
            // Neither prose nor a one-segment directory that is any word is a use.
            "web/README.md": `Uses @s/unused.\n`,
            "web/README.html": `<p>Read the docs.</p>\n`,
            "docs/package.json": pkg("@s/docs"),
            ...packages("code", "types", "tested", "packed", "unused", "css", "configured", "spawned", "tooled", "both"),
            "libs/css/house.css": `:root {}\n`,
            "libs/runner/package.json": pkg("@s/runner", { bin: { "suite-run": "bin.js" } }),
        }),
    ).toEqual({
        "web>code": "code",
        "web>types": "types",
        "web>tested": "tooling",
        "web>packed": "reference",
        "web>unused": "none",
        "web>css": "code",
        "web>spawned": "reference",
        "web>tooled": "tooling",
        "web>both": "reference",
        "web>docs": "none",
        "web>runner": "tooling",
        "web>configured": "tooling",
    });
});

test("a file belongs to the innermost package holding it, and counts only for a dependency that package declares, by its whole name", async () => {
    expect(
        await usageIn({
            "pnpm-workspace.yaml": workspaceYaml("libs/*", "libs/outer/inner"),
            "libs/outer/package.json": pkg("@s/outer", { dependencies: deps("@s/base", "@s/inner") }),
            // Its own file by path and by name, a package it never declared, and one whose name only starts with a declared one's.
            "libs/outer/src/index.ts": `import { a } from "./a";\nimport { b } from "@s/outer/b";\nimport { c } from "@s/undeclared";\nimport { d } from "@s/base-node";\nimport type { I } from "../inner/src/index";\n`,
            "libs/outer/inner/package.json": pkg("@s/inner", { dependencies: deps("@s/base") }),
            "libs/outer/inner/src/index.ts": `import type { B } from "@s/base";\n`,
            ...packages("base", "base-node", "undeclared"),
            // Not a dependent, so its files are nobody's use.
            "libs/base/src/index.ts": `import "@s/inner";\n`,
        }),
    ).toEqual({ "outer>base": "none", "outer>inner": "types", "inner>base": "types" });
});

test("tests, scripts and tool configs are tooling; the code a package ships is not", () => {
    const tooling = ["src/a.test.ts", "test/setup.ts", "scripts/build.mjs", "electron.vite.config.ts", "tsconfig.app.json", ".oxlintrc.json"];
    const shipped = ["src/index.ts", "src/testing-utils/x.ts", "deploy.config.ts", "Dockerfile", "src/config.ts"];
    expect([...tooling, ...shipped].filter(isTooling)).toEqual(tooling);
});
