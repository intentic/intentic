import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { findTsconfig, projectsOf } from "./project.js";

let dir: string;
const at = (path: string): string => join(dir, path);
const write = (files: Readonly<Record<string, string | object>>): void => {
    for (const [path, content] of Object.entries(files)) {
        mkdirSync(dirname(at(path)), { recursive: true });
        writeFileSync(at(path), typeof content === "string" ? content : JSON.stringify(content));
    }
};
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lsp-project-"));
});
afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
});

const tsconfigs = (file: string): string[] => projectsOf(at(file)).map(({ tsconfig }) => tsconfig.slice(dir.length + 1));

test("a file answers to what its package's typecheck script checks, a nested tsconfig to itself unless the script names it", () => {
    write({
        "package.json": { name: "@fixture/app", scripts: { typecheck: "bun check -p tsconfig.test.json && bun check -p editor" } },
        "tsconfig.json": "{}",
        "tsconfig.test.json": "{}",
        "editor/tsconfig.json": "{}",
        "fixtures/one/tsconfig.json": "{}",
    });
    expect(tsconfigs("src/a.ts")).toEqual(["tsconfig.test.json", "editor/tsconfig.json"]);
    expect(tsconfigs("editor/a.ts")).toEqual(["tsconfig.test.json", "editor/tsconfig.json"]);
    expect(tsconfigs("fixtures/one/a.ts")).toEqual(["fixtures/one/tsconfig.json"]);
    expect(projectsOf(at("src/a.ts"))[0]?.name).toBe("@fixture/app");
});

test("a package with no tsconfig.json of its own answers with the one its script names", () => {
    write({ "package.json": { scripts: { typecheck: "tsc --noEmit -p tsconfig.app.json" } }, "tsconfig.app.json": "{}" });
    expect(tsconfigs("src/a.ts")).toEqual(["tsconfig.app.json"]);
});

test("without a typecheck script, the nearest tsconfig.json; for a test, the tsconfig.test.json beside it", () => {
    write({ "tsconfig.json": "{}", "tsconfig.test.json": "{}", "plain/tsconfig.json": "{}" });
    expect(tsconfigs("deep/a.ts")).toEqual(["tsconfig.json"]);
    expect(tsconfigs("deep/a.test.ts")).toEqual(["tsconfig.test.json"]);
    expect(findTsconfig(at("plain/a.test.ts"))).toBe(at("plain/tsconfig.json"));
});

test("a file under no tsconfig has no project", () => {
    write({ "package.json": { name: "bare" }, "a.ts": "" });
    expect(tsconfigs("a.ts")).toEqual([]);
});

test("a Vue package whose vue-tsc is missing or of another major says so instead of being checked without its components", () => {
    const manifest = { name: "@fixture/vue", devDependencies: { "vue-tsc": "*" }, scripts: { typecheck: "vue-tsc --noEmit -p tsconfig.app.json" } };
    write({ "package.json": manifest, "tsconfig.json": "{}", "tsconfig.app.json": "{}" });
    expect(projectsOf(at("src/a.vue"))).toEqual([
        { tsconfig: at("tsconfig.app.json"), name: "@fixture/vue", vue: { unsupported: "vue-tsc is not installed there" } },
    ]);
    write({ "node_modules/vue-tsc/package.json": { name: "vue-tsc", version: "2.2.0" } });
    expect(projectsOf(at("src/a.vue"))[0]?.vue).toEqual({
        unsupported: "it reads components as vue-tsc 3 does, and vue-tsc 2.2.0 is installed there",
    });
});
