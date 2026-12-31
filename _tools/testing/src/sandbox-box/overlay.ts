import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { docker, labelOf } from "./docker.js";

// This checkout's daemon over an image's own, as a dev sandbox runs it: the trees _sandbox/sandbox/scripts/dev-mounts.mjs
// names (each compiled dist, and netd as build-netd.sh last left it) and the manifests the entrypoint lays over the baked
// ones (dev-heal-manifests.mjs). A dev sandbox binds them; here they are copied into a container once and kept as an image,
// since a bind mount names a path on the engine's machine (docker.ts), and every box of the run starts from it.

const COPIES_AT_ONCE = 6;

interface Tree {
    readonly source: string;
    readonly target: string;
}

const devTrees = (checkout: string): readonly Tree[] =>
    execFileSync("node", [join(checkout, "_sandbox/sandbox/scripts/dev-mounts.mjs")], { encoding: "utf8" })
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => {
            const [source = "", target = ""] = line.split(":");
            return { source, target };
        });

const packageManifests = (checkout: string): readonly string[] =>
    readdirSync(checkout)
        .filter((group) => group.startsWith("_"))
        .flatMap((group) => readdirSync(join(checkout, group)).map((name) => join(group, name, "package.json")))
        .filter((manifest) => existsSync(join(checkout, manifest)));

/** An image of `image` with `checkout`'s build over it, labelled as `run`'s, with which it is removed (`removeRun`): a commit keeps its container's labels. */
export const overlaidImage = async (image: string, checkout: string, run: string): Promise<string> => {
    const trees = devTrees(checkout);
    const mounted = trees.find(({ source }) => source === checkout);
    if (mounted === undefined) {
        throw new Error("dev-mounts.mjs no longer names the checkout itself, which the entrypoint reads the manifests from");
    }
    if (!trees.some(({ source }) => relative(checkout, source) === "_sandbox/sandbox/dist")) {
        throw new Error(
            "this checkout has no built daemon (_sandbox/sandbox/dist): build it first, with `pnpm turbo run build --filter=@intentic/sandbox`",
        );
    }
    const container = (await docker(["create", "--label", labelOf(run), image])).trim();
    const stage = mkdtempSync(join(tmpdir(), "sandbox-overlay-"));
    try {
        const laid = (path: string): void => {
            mkdirSync(join(stage, dirname(path)), { recursive: true });
            cpSync(join(checkout, path), join(stage, path), { recursive: true });
        };
        const waiting = trees.filter((tree) => tree !== mounted);
        const copy = async (): Promise<void> => {
            for (let tree = waiting.pop(); tree !== undefined; tree = waiting.pop()) {
                const { source, target } = tree;
                // A package the image was built without has nowhere to go yet: the entrypoint lays it in from the checkout.
                await docker(["cp", `${source}/.`, `${container}:${target}`]).catch(() => laid(relative(checkout, source)));
            }
        };
        await Promise.all(Array.from({ length: COPIES_AT_ONCE }, copy));
        const scripts = "_sandbox/sandbox/scripts";
        const scriptFiles = readdirSync(join(checkout, scripts)).filter((name) => name.endsWith(".mjs"));
        for (const file of [
            "pnpm-workspace.yaml",
            "package.json",
            ...packageManifests(checkout),
            ...scriptFiles.map((name) => join(scripts, name)),
        ]) {
            laid(file);
        }
        await docker(["cp", `${stage}/.`, `${container}:${mounted.target}`]);
        const tag = `intentic-sandbox-box:${run}`;
        await docker(["commit", container, tag], 300_000);
        return tag;
    } finally {
        rmSync(stage, { recursive: true, force: true });
        await docker(["rm", "-f", "-v", container]);
    }
};
