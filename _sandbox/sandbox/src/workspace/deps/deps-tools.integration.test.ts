import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import { depsTools, type DepsToolDeps, installTool, statusTool } from "./deps-tools.js";
import type { ProjectSetupStatus, SetupState } from "../layout/workspace-setup.js";

// The tools as the model meets them: the same definitions the server mounts, called by their handlers and answered in
// text.
type CallToolResult = Awaited<ReturnType<ReturnType<typeof statusTool>["handler"]>>;
const textOf = (result: CallToolResult): string => result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
const install = async (deps: DepsToolDeps, projects: string[]): Promise<string> => textOf(await installTool(deps).handler({ projects }, {}));
const status = async (deps: DepsToolDeps): Promise<string> => textOf(await statusTool(deps).handler({}, {}));

const project = (dir: string, state: SetupState): ProjectSetupStatus => ({
    dir,
    recipe: { ecosystem: "node", manager: "pnpm", command: "pnpm install", evidence: "pnpm-lock.yaml", marker: "node_modules" },
    state,
});

// The coordinator as the tool reads it: each status() read answers the next state in `states`, then keeps the last.
const coordinator = (dir: string, initial: SetupState, states: readonly SetupState[]): DepsToolDeps["dependencies"] => {
    let read = 0;
    return unstubbed<DepsToolDeps["dependencies"]>("dependencies", {
        requestInstall: async (dirs) => ({
            projects: [project(dir, initial)],
            queued: dirs.filter((each) => each === dir && (initial === "needs-setup" || initial === "stale")),
        }),
        // The last state repeats once the list runs out, which is how an install that never finishes reads.
        status: async () => [project(dir, states[Math.min(read++, states.length - 1)] ?? initial)],
        // No end is ever reported here: these scripted states are read on the wait's floor interval.
        installEnded: () => new Promise(() => undefined),
    });
};

const deps = (dependencies: DepsToolDeps["dependencies"], over: Partial<DepsToolDeps> = {}): DepsToolDeps => ({
    dependencies,
    canInstall: true,
    origin: { kind: "request", conversationId: "c1" },
    waitMs: 2_000,
    pollMs: 1,
    ...over,
});

// The states each status read answers in turn, the last repeating: an install the daemon never reported the end of.
test.each<[string, SetupState[], number, string]>([
    ["ready once it was installing is installed", ["needs-setup", "installing", "ready"], 2_000, "app: installed."],
    ["still behind once it was installing finished without mending it", ["installing", "needs-setup"], 2_000, "app: the daemon's install finished, but"],
    ["still installing when the wait is up is pending, never done", ["installing"], 20, "app: still installing after the wait."],
])("a project %s", async (_what, states, waitMs, answer) => {
    expect(await install(deps(coordinator("app", "needs-setup", states), { waitMs }), ["app"])).toContain(answer);
});

// 2026-10-20: the wait is woken by the coordinator's report that the install ended, not by a scan every two seconds.
test.each<[SetupState, string]>([
    ["ready", "app: installed."],
    ["stale", "app: the daemon's install finished, but"],
])("an install reported ended leaving the project %s is answered at once, with one scan before and one after", async (after, answer) => {
    let state: SetupState = "needs-setup";
    let reads = 0;
    const waiting = Promise.withResolvers<void>();
    const ended = Promise.withResolvers<boolean>();
    const dependencies = unstubbed<DepsToolDeps["dependencies"]>("dependencies", {
        requestInstall: async (dirs) => ({ projects: [project("app", "needs-setup")], queued: dirs }),
        status: async () => {
            reads += 1;
            return [project("app", state)];
        },
        installEnded: () => {
            waiting.resolve();
            return ended.promise;
        },
    });
    const text = install(deps(dependencies, { pollMs: 60_000, waitMs: 120_000 }), ["app"]);
    await waiting.promise;
    state = after;
    ended.resolve(true);
    expect(await text).toContain(answer);
    expect(reads).toBe(2);
});

test("a project that exists only on the conversation's branch is named, with the command to install it privately", async () => {
    const tree = await mkdtemp(join(tmpdir(), "deps-tools-"));
    await mkdir(join(tree, "video"), { recursive: true });
    await writeFile(join(tree, "video", "package.json"), "{}");
    await writeFile(join(tree, "video", "package-lock.json"), "{}");
    const dependencies = coordinator("app", "ready", ["ready"]);
    const installed = await install(deps(dependencies, { worktree: tree }), ["video"]);
    expect(installed).toContain("video: exists only on this conversation's branch. Run `npm install` in it yourself");
    const listed = await status(deps(dependencies, { worktree: tree }));
    expect(listed).toContain("app: ready.");
    expect(listed).toContain("video: exists only on this conversation's branch.");
});

test("a role that cannot install has no install tool", () => {
    const dependencies = coordinator("app", "ready", ["ready"]);
    expect(depsTools(deps(dependencies, { canInstall: false })).map((tool) => tool.name)).toEqual(["status"]);
    expect(depsTools(deps(dependencies)).map((tool) => tool.name)).toEqual(["status", "install"]);
});
