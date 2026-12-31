#!/usr/bin/env node
// The folder a `registry` extension's own repository holds, built from its source here: the manifest, its built dist, its
// skills and whatever else the manifest promises, its README and the licence. A sandbox clones that repository at a
// commit and runs it as it stands, installing and building nothing, so every bundle carries what it imports, which is
// checked here. Nothing in it is written by hand: _extensions/README.md says how one is published.
//   pnpm extension:standalone <name>     writes .extension-out/<name>/
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join, posix } from "node:path";
import { pathToFileURL } from "node:url";
import { bundleProblem, bundleSpecifiers } from "../../../_shared/extension-manifest/src/bundle.ts";
import { repoRoot } from "../../constants/src/node.mjs";
import { delivered } from "../image/payload.mjs";

const MANIFEST = "intentic-extension.json";
const SOURCE = "https://github.com/intentic/intentic";

// A native module no bundle can carry, which baileys (the whatsapp gateway) loads only where it is installed.
const OPTIONAL = new Set(["sharp"]);

/** Every file and folder a manifest names, relative to it. */
export const promisedBy = ({ entry, server, contributes = {} }) =>
    [
        entry,
        server,
        contributes.bin,
        contributes.agent?.path,
        contributes.environment?.fragment,
        // Its command's program, and the module the extension host runs instead of it where they are two files.
        ...(contributes.processes ?? []).flatMap(({ command, module }) => [...new Set([command.split(" ")[1], module])]),
        ...(contributes.capabilities ?? []).flatMap(({ skill, fragment }) => [skill, fragment]),
    ].filter((path) => path !== undefined);

/** A README's text with each relative link to something `carried` does not hold pointed at the source it was written in. */
export const standaloneReadme = (text, dir, carried) =>
    text.replace(/\]\((?![a-z]+:|#)([^)\s]+)\)/g, (link, target) =>
        carried(target.split("#")[0]) ? link : `](${SOURCE}/blob/main/${posix.join(dir, target)})`,
    );

/** What a bundle imports that a clone could not resolve: anything but Node's own modules and the chunks beside it. */
export const unresolved = (source) =>
    bundleSpecifiers(source).filter((name) => !/^(?:node:|\.\.?\/)/u.test(name) && !builtinModules.includes(name) && !OPTIONAL.has(name));

const filesUnder = (dir) =>
    readdirSync(dir, { withFileTypes: true, recursive: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name));

// Why the built folder would not run from a clone, one sentence each.
const problemsIn = (out, manifest) => {
    const missing = promisedBy(manifest).filter((path) => !existsSync(join(out, path)));
    if (missing.length > 0) {
        return missing.map((path) => `the manifest names ${path}, which the build did not produce`);
    }
    const entry = manifest.entry === undefined ? undefined : join(out, manifest.entry);
    const bin = manifest.contributes?.bin === undefined ? [] : filesUnder(join(out, manifest.contributes.bin));
    const scripts = filesUnder(join(out, "dist")).filter((path) => path.endsWith(".js") || bin.includes(path));
    return [
        ...scripts.flatMap((path) => {
            const source = readFileSync(path, "utf8");
            const problem = path === entry ? bundleProblem(source) : unresolved(source).map((name) => `imports ${name}, which a clone does not have`)[0];
            return problem === undefined ? [] : [`${path}: ${problem}`];
        }),
        ...bin
            .filter((path) => (statSync(path).mode & 0o111) === 0 || !readFileSync(path, "utf8").startsWith("#!"))
            .map((path) => `${path} is not an executable script`),
    ];
};

const build = (root, name) => {
    const dir = `_extensions/${name}`;
    const { status } = spawnSync("pnpm", ["turbo", "run", "build", `--filter=@intentic/ext-${name}`], { cwd: root, stdio: "inherit" });
    if (status !== 0) {
        return [`the build of @intentic/ext-${name} failed`];
    }
    const out = join(root, ".extension-out", name);
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    const manifest = JSON.parse(readFileSync(join(root, dir, MANIFEST), "utf8"));
    for (const item of new Set([MANIFEST, "dist", ...promisedBy(manifest).map((path) => path.split("/")[0])])) {
        cpSync(join(root, dir, item), join(out, item), { recursive: true });
    }
    cpSync(join(root, "LICENSE"), join(out, "LICENSE"));
    writeFileSync(join(out, "README.md"), standaloneReadme(readFileSync(join(root, dir, "README.md"), "utf8"), dir, (path) => existsSync(join(out, path))));
    // `type` is what makes Node read the bundles as modules; the rest says what this is and where its source is.
    const { version, description, license } = JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8"));
    const repository = { type: "git", url: `git+${SOURCE}.git`, directory: dir };
    writeFileSync(
        join(out, "package.json"),
        `${JSON.stringify({ name: `intentic-${name}`, version, description, license, private: true, type: "module", repository }, null, 4)}\n`,
    );
    return problemsIn(out, manifest);
};

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const root = repoRoot(import.meta.url);
    const name = process.argv[2];
    const names = delivered(root, "registry");
    if (!names.includes(name)) {
        console.error(`usage: pnpm extension:standalone <${names.join("|")}> (the extensions _extensions/delivery.json marks \`registry\`)`);
        process.exit(2);
    }
    const problems = build(root, name);
    if (problems.length > 0) {
        console.error(problems.join("\n"));
        process.exit(1);
    }
    console.log(`.extension-out/${name}/ is what the extension's repository holds`);
}
