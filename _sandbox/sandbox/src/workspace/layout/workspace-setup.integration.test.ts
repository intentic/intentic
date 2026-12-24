import type { ManagedProcesses } from "../../processes/managed-processes.js";
import { diskTree } from "../disk-tree.testing.js";
import { discoverProjects, installPanelKey, type ProjectSetupStatus, setupNoticeFor, setupStateOf } from "./workspace-setup.js";

test("a project is found where its first manifest is, by the manager its packageManager field or its lockfile names", async () => {
    const root = await diskTree({
        "api/package.json": "{}",
        "api/yarn.lock": "",
        "field/package.json": `{"packageManager":"yarn@4.0.0"}`,
        "field/package-lock.json": "",
        "plain/package.json": "{}",
        // One project: its members aren't installed separately.
        "repo/package.json": "{}",
        "repo/pnpm-lock.yaml": "",
        "repo/_editor/web/package.json": "{}",
        "service/requirements.txt": "requests==2.32.0",
        // A repo's own refs/ is not the reference shelf, which must not nag for an install; nor is anything vendored.
        "own/refs/package.json": "{}",
        "refs/react/package.json": "{}",
        "vendored/node_modules/left-pad/package.json": "{}",
        "vendored/dist/package.json": "{}",
    });
    expect((await discoverProjects(root)).map(({ dir, recipe }) => [dir, recipe.manager, recipe.marker])).toEqual([
        ["api", "yarn", "node_modules"],
        ["field", "yarn", "node_modules"],
        ["own/refs", "npm", "node_modules"],
        ["plain", "npm", "node_modules"],
        ["repo", "pnpm", "node_modules"],
        ["service", "python3", ".venv"],
    ]);
});

const NEEDS = JSON.stringify({ name: "app", dependencies: { "left-pad": "^1.3.0" } });
const LOCKED = `lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    dependencies:\n      left-pad:\n        specifier: ^1.3.0\n        version: 1.3.0\n`;
const leftPad = (version: string): string => JSON.stringify({ name: "left-pad", version });
const stateOf = async (files: Record<string, string>, { installing = false, available = true } = {}) => {
    const root = await diskTree(Object.fromEntries(Object.entries(files).map(([path, content]) => [`app/${path}`, content])));
    const [project] = await discoverProjects(root);
    // Only `running` matters here; the rest of the manager is irrelevant to readiness.
    const processes = { running: (key: string) => installing && key === installPanelKey("app") } as ManagedProcesses;
    return setupStateOf(root, project!, processes, async () => available);
};

test("a project's state is what its installed tree says beside its manifest and lockfile", async () => {
    const manifest = { "package.json": NEEDS, "pnpm-lock.yaml": LOCKED };
    expect(await stateOf(manifest)).toEqual({ state: "needs-setup" });
    expect(await stateOf(manifest, { available: false })).toEqual({ state: "unsupported" });
    // An install under way has already made an empty node_modules.
    expect(await stateOf({ ...manifest, "node_modules/": "" }, { installing: true })).toEqual({ state: "installing" });
    // What an agent leaves behind by adding a dependency without installing it.
    expect(await stateOf({ ...manifest, "node_modules/": "" })).toEqual({ state: "stale", unresolved: [{ dir: "", names: ["left-pad"] }] });
    // A catalog bump leaves every name resolving, so only the version says the tree is behind the lockfile.
    expect(await stateOf({ ...manifest, "node_modules/left-pad/package.json": leftPad("1.2.0") })).toEqual({
        state: "stale",
        outdated: [{ dir: "", name: "left-pad", installed: "1.2.0", locked: "1.3.0" }],
    });
    expect(await stateOf({ ...manifest, "node_modules/left-pad/package.json": leftPad("1.3.0") })).toEqual({ state: "ready" });
    // Nothing here can read what a .venv was supposed to contain, so one that is there is never called stale.
    expect(await stateOf({ "requirements.txt": "requests==2.32.0", ".venv/": "" })).toEqual({ state: "ready" });
});

test("a panel key survives as a tmux session name and can't collide with an app panel", () => {
    expect(["", "clients/foo", "my.project"].map(installPanelKey)).toEqual(["root--install", "clients_foo--install", "my_project--install"]);
});

const status = (over: Partial<ProjectSetupStatus>): ProjectSetupStatus =>
    ({
        dir: "app",
        recipe: { ecosystem: "node", manager: "pnpm", command: "pnpm install", evidence: "pnpm-lock.yaml", marker: "node_modules" },
        state: "needs-setup",
        ...over,
    }) as ProjectSetupStatus;

// The model otherwise rediscovers each of these through failing tools, or runs an install where it must not.
test("the turn is told what is missing and whether installing it is its own to do, and nothing when all is well", () => {
    expect(setupNoticeFor([status({ state: "ready" }), status({ dir: "other", state: "installing" })])).toBeUndefined();
    const fresh = (reach?: Parameters<typeof setupNoticeFor>[1]): string => setupNoticeFor([status({ dir: "" })], reach) ?? "";
    expect(fresh("own-copy")).toContain("the workspace root: has never been set up and needs `pnpm install`. Run it there");
    expect(fresh("main-tree")).toContain("Run it there");
    expect(fresh("ask-owner")).not.toContain("Run it there");
    expect(fresh()).toBe(fresh("ask-owner"));
    const drifted = setupNoticeFor([
        status({ dir: "gone", state: "unsupported" }),
        status({ dir: "behind", state: "stale", unresolved: [{ dir: "", names: ["left-pad", "zod"] }] }),
        status({ dir: "old", state: "stale", outdated: [{ dir: "", name: "vue", installed: "3.4.0", locked: "3.5.0" }] }),
    ]);
    expect(drifted).toContain("not installed in this sandbox");
    expect(drifted).toContain("behind: 2 declared dependencies are not installed (left-pad, zod)");
    expect(drifted).toContain("vue 3.4.0 → 3.5.0");
    expect(drifted).toContain("do not run a repair install yourself");
});
