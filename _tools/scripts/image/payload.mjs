#!/usr/bin/env node
// How each extension of this repository reaches a sandbox (_extensions/delivery.json: `image`, baked and on in every
// sandbox, or `registry`, installed on purpose from a repository of its own), and what the sandbox image carries
// compiled: the packages prepare-image-trees.sh builds, which affected.mjs, the licences and the runtime-deps checks
// read too. Node builtins only: affected.mjs runs before the install.
//   node _tools/scripts/image/payload.mjs trees     one `<package>:<path under .image-out>` a line
//   node _tools/scripts/image/payload.mjs bundles   one extension folder a line
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { repoRoot } from "../../constants/src/node.mjs";

const DELIVERIES = ["image", "registry"];
const MANIFEST = "intentic-extension.json";

const json = (path) => JSON.parse(readFileSync(path, "utf8"));

/** Every extension folder and its delivery; a folder with no mark, or a mark with no folder, is an error. */
export const deliveries = (root) => {
    const marks = json(join(root, "_extensions/delivery.json"));
    const folders = readdirSync(join(root, "_extensions")).filter((name) => existsSync(join(root, "_extensions", name, MANIFEST)));
    const wrong = [
        ...folders.filter((name) => !DELIVERIES.includes(marks[name])).map((name) => `${name} is marked ${marks[name] ?? "nothing"}`),
        ...Object.keys(marks)
            .filter((name) => !folders.includes(name))
            .map((name) => `${name} has no ${MANIFEST}`),
    ];
    if (wrong.length > 0) {
        throw new Error(`_extensions/delivery.json gives every extension one of ${DELIVERIES.join(", ")}: ${wrong.join("; ")}`);
    }
    return new Map(folders.toSorted().map((name) => [name, marks[name]]));
};

/** The extension folders delivered one way. */
export const delivered = (root, delivery) => [...deliveries(root)].flatMap(([name, mark]) => (mark === delivery ? [name] : []));

/**
 * The image's compiled payload. A TREE is a package deployed with its production dependencies: the daemon, the CLI and
 * each image extension the daemon starts a process of. A BUNDLE is the self-contained dist of an image extension whose
 * backend runs inside the daemon's extension host. Every other image extension is its manifest and its data alone.
 */
export const imagePayload = (root) => {
    const extensions = delivered(root, "image").map((name) => ({ name, manifest: json(join(root, "_extensions", name, MANIFEST)) }));
    const runs = ({ manifest }) => (manifest.contributes?.processes ?? []).length > 0;
    return {
        trees: new Map([
            ["@intentic/sandbox", "sandbox"],
            ["@intentic/cli", "cli"],
            ...extensions.filter(runs).map(({ name }) => [`@intentic/ext-${name}`, `extensions/${name}`]),
        ]),
        bundles: extensions.filter((extension) => !runs(extension) && extension.manifest.server !== undefined).map(({ name }) => name),
    };
};

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const { trees, bundles } = imagePayload(repoRoot(import.meta.url));
    const lines = { trees: [...trees].map((entry) => entry.join(":")), bundles }[process.argv[2]];
    if (lines === undefined) {
        console.error("usage: payload.mjs trees|bundles");
        process.exit(2);
    }
    console.log(lines.join("\n"));
}
