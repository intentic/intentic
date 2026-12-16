import { join } from "node:path";
import { HISTORY_ROOT, WORKSPACE_ROOT } from "@intentic/constants";
import type { JsExecutionPlan } from "./js-runtime.js";
import { formatJsResult, jsToolDescription } from "./js-tool.js";
import { JS_SERVER_NAME, JS_TOOL_NAME } from "../seams/js-tool-names.js";

/* The loop-facing half of the backend, pure part: what the model is told, and the shape a run answers in. */

const dirPlan = (dir: string, overrides: Partial<JsExecutionPlan> = {}): JsExecutionPlan => ({
    cwd: dir,
    env: {},
    readRoots: [dir],
    writeRoots: [dir],
    allowSpawn: false,
    ...overrides,
});

// The three names the mount, the alias and the gate matcher agree on: pinned against each other so a rename
// in one place fails here rather than as a tool that silently stops being gated.
test("the tool name is the server name in the SDK's own spelling", () => {
    expect(JS_TOOL_NAME).toBe(`mcp__${JS_SERVER_NAME}__run`);
});

test("a run's answer reads like a shell's: output, then the status", () => {
    expect(formatJsResult({ exitCode: 0, timedOut: false, stdout: "4\n", stderr: "" }, 120)).toBe("4\n\nexit 0");
    expect(formatJsResult({ exitCode: 1, timedOut: false, stdout: "", stderr: "boom" }, 120)).toBe("--- stderr ---\nboom\nexit 1");
    expect(formatJsResult({ exitCode: 0, timedOut: false, stdout: "", stderr: "" }, 120)).toBe("(no output)\nexit 0");
    expect(formatJsResult({ exitCode: undefined, timedOut: true, stdout: "partial", stderr: "" }, 30)).toBe(
        "partial\nkilled: still running at the 30s timeout",
    );
    expect(formatJsResult({ exitCode: undefined, timedOut: false, stdout: "", stderr: "" }, 30)).toContain("killed before exiting");
});

/* The tool description must match the scoped execution plan enforced by the fence. */
test("the description tells the truth the plan enforces", () => {
    const open = jsToolDescription(dirPlan("/work", { allowSpawn: true }));
    expect(open).toContain("/work");
    expect(open).toContain("child_process");

    const fenced = jsToolDescription(dirPlan("/work", { writeRoots: [], allowSpawn: false }));
    expect(fenced).toContain("/work");
    expect(fenced).not.toContain("child_process");

    const noFs = jsToolDescription(dirPlan("/work", { readRoots: [], writeRoots: [] }));
    expect(noFs).toContain("NO filesystem access");

    // Every variant carries the secret-reference teaching.
    for (const text of [open, fenced, noFs]) {
        expect(text).toContain("{{secret:name}}");
    }
});

// The description opens every request's cached prefix: a checkout's own path in it made each conversation checked out
// outside /work write its whole opening prompt afresh. Its tree and the folders in it are named relative to it.
test("the description is the same in every conversation's checkout", () => {
    const worktree = (name: string): string => join(HISTORY_ROOT, "worktrees", name);
    const at = (root: string, fence: readonly string[] = [root]): string =>
        jsToolDescription({ cwd: root, root, env: {}, readRoots: [...fence, "/tmp", join(HISTORY_ROOT, "logs")], writeRoots: fence, allowSpawn: true });
    expect(at(worktree("harbor-a"))).toBe(at(worktree("harbor-b")));
    expect(at(worktree("harbor-a"))).toBe(at(WORKSPACE_ROOT));
    expect(at(WORKSPACE_ROOT)).toContain(`Reads are allowed under the workspace, /tmp, ${join(HISTORY_ROOT, "logs")}; writes under the workspace.`);

    const fenced = at(worktree("harbor-a"), [join(worktree("harbor-a"), "app"), join(worktree("harbor-a"), "libs/shared")]);
    expect(fenced).toBe(at(WORKSPACE_ROOT, [join(WORKSPACE_ROOT, "app"), join(WORKSPACE_ROOT, "libs/shared")]));
    expect(fenced).toContain("writes under the workspace's app/, the workspace's libs/shared/.");
    expect(fenced).not.toContain("harbor-a");
});
