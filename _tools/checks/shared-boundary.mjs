// Nothing in `_shared/` depends on another part (_shared/README.md): no `workspace:` dependency in a `_shared/*` manifest
// and no import in its files, type-only included, that lands in a member outside `_shared/` and the `_tools/` foundation.
// EXCEPTIONS holds each standing break with the reason it stands; keeping or cutting one is the owner's decision.
import { posix } from "node:path";
import { importsOf } from "./lib/imports.mjs";
import { perTree } from "./lib/tree.mjs";
import { readWorkspaceGraph } from "./lib/workspace-graph.mjs";

// "<package in _shared/> -> <package outside it>": why the edge stands.
const EXCEPTIONS = new Map([
    [
        "@intentic/extension-ui -> @intentic/ui",
        "The extension UI kit is a curated slice of the app's design system: src/ re-exports _editor/ui, scripts/build.mjs compiles it from there, and the host's import map supplies the shell's own instances at runtime (extension-ui/README.md). Needs an owner decision: move the slice into _shared/, or accept the edge.",
    ],
]);

const CODE = /\.(ts|tsx|mts|cts|js|mjs|cjs|vue)$/;
const MANIFEST = /^_shared\/[^/]+\/package\.json$/;

// The members of a tree's workspace, and which of them `_shared/` may stand on. `_tools/` holds what every part needs
// (_tools/README.md), but only a member of it that itself stays inside the two: a harness that reaches the platform
// would be a way round the rule.
const workspaceOf = perTree((tree) => {
    const graph = readWorkspaceGraph(tree);
    const inside = new Set([...graph.packages.values()].filter(({ dir }) => /^_(shared|tools)\//.test(dir)).map(({ name }) => name));
    for (let leaving = [undefined]; leaving.length > 0;) {
        leaving = [...inside].filter((name) => {
            const { dir, deps } = graph.packages.get(name);
            return dir.startsWith("_tools/") && [...deps].some((dep) => !inside.has(dep));
        });
        for (const name of leaving) {
            inside.delete(name);
        }
    }
    return { graph, inside, ownerOf: (path) => graph.byDir.find(([dir]) => path === dir || path.startsWith(`${dir}/`))?.[1] };
});

// The member an import lands in, or the part it lands in when no member owns the path; undefined when it lands nowhere
// this rule is about (a third-party package, a root file, a path outside the checkout).
const targetOf = ({ graph, ownerOf }, path, specifier) => {
    if (!specifier.startsWith(".")) {
        const name = specifier
            .split("/")
            .slice(0, specifier.startsWith("@") ? 2 : 1)
            .join("/");
        return graph.packages.has(name) ? name : undefined;
    }
    const landed = posix.normalize(posix.join(posix.dirname(path), specifier));
    const part = /^(_[^/]+)\//.exec(landed)?.[1];
    return ownerOf(landed) ?? (part === "_shared" || part === "_tools" ? undefined : part);
};

// What one file of `_shared/` depends on outside the two parts, as `{ from, target, line, how }`.
const importsOut = (workspace, path, text) => {
    const from = workspace.ownerOf(path) ?? "_shared";
    return importsOf(text).flatMap(({ specifier, typeOnly, line }) => {
        const target = targetOf(workspace, path, specifier);
        return target === undefined || target === from || workspace.inside.has(target) ? [] : [{ from, target, line, how: typeOnly ? "imports types from" : "imports" }];
    });
};
const declaredOut = ({ graph, inside, ownerOf }, path, text) => {
    const from = ownerOf(path);
    const lines = text.split("\n");
    return [...(graph.packages.get(from)?.deps ?? [])]
        .filter((name) => !inside.has(name))
        .sort()
        .map((target) => ({ from, target, line: lines.findIndex((line) => line.includes(`"${target}"`)) + 1, how: "declares" }));
};

export const rules = [
    {
        id: "shared-boundary",
        subjects: (path) => path.startsWith("_shared/") && (CODE.test(path) || MANIFEST.test(path)),
        allow: false,
        crossFile: true,
        find: (text, path, { tree }) => {
            const workspace = workspaceOf(tree);
            const described = (target) => (workspace.graph.packages.has(target) ? `${target} (${workspace.graph.packages.get(target).dir})` : `${target}/`);
            return (MANIFEST.test(path) ? declaredOut : importsOut)(workspace, path, text)
                .filter(({ from, target }) => !EXCEPTIONS.has(`${from} -> ${target}`))
                .map(({ from, target, line, how }) => ({ line, why: `${from} ${how} ${described(target)}` }));
        },
        heading:
            "A package in _shared/ depends on another part (_shared/README.md): move what it needs into _shared/, turn the edge around, or record the decision in EXCEPTIONS (_tools/checks/shared-boundary.mjs) with its reason",
    },
];
