import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readModules } from "./modules.js";

const pkg = (name: string): string => JSON.stringify({ name });
const crate = (name: string): string => `[package]\nname = "${name}"\nversion = "0.1.0"\n`;

test.each<[string, Record<string, string>, Record<string, string>]>([
    [
        "every named package dir, whatever the layout, and none without a manifest that names it",
        {
            "package.json": pkg("@shop/root"),
            "_apps/web/package.json": pkg("@shop/web"),
            "_apps/web/operator/package.json": pkg("@shop/web-operator"),
            "scratch/tool/package.json": pkg("@shop/tool"),
            "_libs/notes/README.md": "",
            "_libs/broken/package.json": "{",
            "_libs/anon/package.json": JSON.stringify({ version: "1.0.0" }),
        },
        { "_apps/web": "@shop/web", "_apps/web/operator": "@shop/web-operator", "scratch/tool": "@shop/tool" },
    ],
    ["the repo's own manifest when nothing under it is a module", { "package.json": pkg("@shop/cli"), "src/index.ts": "" }, { "": "@shop/cli" }],
    ["nothing where nothing names itself", { "src/main.py": "" }, {}],
    [
        "no ignored dir and no nested repo, whose packages are its own",
        {
            "_apps/web/package.json": pkg("@shop/web"),
            "_apps/web/node_modules/left-pad/package.json": pkg("left-pad"),
            ".cache/x/package.json": pkg("@shop/cached"),
            "vendor/other/.git": "gitdir: /history/gits/other\n",
            "vendor/other/package.json": pkg("@other/app"),
        },
        { "_apps/web": "@shop/web" },
    ],
    [
        "a Cargo workspace by its crates, one with an npm binding by its package, and none of cargo's packaged copies",
        {
            "Cargo.toml": '[workspace]\nmembers = ["crates/*"]\n',
            "crates/core/Cargo.toml": crate("shop-core"),
            "bindings/node/Cargo.toml": crate("shop-napi"),
            "bindings/node/package.json": pkg("@shop/native"),
            "crates/broken/Cargo.toml": "[package\nname =",
            "target/package/shop-core-0.1.0/Cargo.toml": crate("shop-core"),
        },
        { "bindings/node": "@shop/native", "crates/core": "shop-core" },
    ],
    ["a target dir that is not cargo's", { "deploy/target/aws/package.json": pkg("@shop/aws") }, { "deploy/target/aws": "@shop/aws" }],
])("readModules finds %s", async (_what, files, expected) => {
    const dir = await mkdtemp(join(tmpdir(), "modules-"));
    for (const [path, content] of Object.entries(files)) {
        await mkdir(join(dir, path, ".."), { recursive: true });
        await writeFile(join(dir, path), content);
    }
    expect(Object.fromEntries((await readModules(dir)).map((module) => [module.dir, module.name]))).toEqual(expected);
});
