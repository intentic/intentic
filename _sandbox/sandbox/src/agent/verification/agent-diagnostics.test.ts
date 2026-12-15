import { HISTORY_ROOT, WORKSPACE_ROOT } from "@intentic/constants";
import type { HookInput, HookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import type { IsolationPlan, TurnPlacement } from "../../conversations/worktrees/isolation.js";
import { forgetNamespaceEntry, registerMountEntry, type NamespaceEntryReference } from "../../workload/namespace-entry.js";
import { syncHookOutput } from "../run/harness/harness-hooks.testing.js";
import { type DiagRequest, type DiagRunner, editDiagnostics, type ModulesProbe, type TypeCheckRequest, type TypeCheckRunner } from "./agent-diagnostics.js";
import { EDIT_TOOLS } from "../../rules/edit-tools.js";
import type { ShellEdit, ShellEditTracker } from "../tools/agent-shell-edits.js";

const PLAN: IsolationPlan = {
    worktree: `${HISTORY_ROOT}/worktrees/c1`,
    root: WORKSPACE_ROOT,
    mirrors: ["intentic/node_modules"],
    overlays: `${HISTORY_ROOT}/overlays/c1`,
    fence: undefined,
};
// A turn that got its namespace, which is the ordinary case wherever the container can build one.
const ANCHORED: TurnPlacement = { plan: PLAN, anchor: { pid: 4321, cwd: WORKSPACE_ROOT, plan: PLAN, dispose: () => {} } };
// A turn that is isolated but unenforced: no CAP_SYS_ADMIN, so the worktree stands on its own paths.
const UNANCHORED: TurnPlacement = { plan: PLAN };

const RESOLVABLE: ModulesProbe = async () => ({ kind: "installed", missing: [] });
const MISSING: ModulesProbe = async () => ({ kind: "absent" });
const stale =
    (...missing: string[]): ModulesProbe =>
    async () => ({ kind: "installed", missing });

type Diagnostics = ReturnType<typeof editDiagnostics>;

// Fires one edit call at a hook set.
const fire = async ({ hooks }: Diagnostics, toolInput: unknown) => {
    const matcher = hooks.PostToolUse?.find((entry) => entry.matcher === EDIT_TOOLS);
    const input = { hook_event_name: "PostToolUse", tool_name: "Edit", tool_input: toolInput, tool_use_id: "t1" } as unknown as HookInput;
    return matcher!.hooks[0]!(input, "t1", { signal: new AbortController().signal });
};

// Fires one settled Bash call: its command and what it printed, with the tmux wrapper's exit footer.
const ran = async ({ hooks }: Diagnostics, command: string, stdout: string, exit = 0) => {
    const matcher = hooks.PostToolUse?.find((entry) => entry.matcher === "Bash");
    const input = {
        hook_event_name: "PostToolUse",
        tool_name: "Bash",
        tool_input: { command },
        tool_response: { stdout: `${stdout}\n--- [exit ${exit}, 1.2s]`, stderr: "" },
        tool_use_id: "t2",
    } as unknown as HookInput;
    return matcher!.hooks[0]!(input, "t2", { signal: new AbortController().signal });
};

const contextOf = (result: HookJSONOutput): string =>
    (syncHookOutput(result).hookSpecificOutput as { additionalContext?: string } | undefined)?.additionalContext ?? "";

// A type checker that answers the same lines whatever it is asked, and records what it was asked.
const checker = (...lines: string[]): TypeCheckRunner & { readonly requests: TypeCheckRequest[] } => {
    const requests: TypeCheckRequest[] = [];
    return Object.assign(
        async (request: TypeCheckRequest) => {
            requests.push(request);
            return { kind: "checked" as const, lines };
        },
        { requests },
    );
};

const ERRORS = ["src/app.ts:12:5: error TS2304: Cannot find name 'foo'.", "src/app.ts:14:1: warning TS6133: 'bar' is declared but never used."];

const APP = `${WORKSPACE_ROOT}/src/app.ts`;

test("an edit is never type-checked as it lands: the compiler waits for the turn's end", async () => {
    const types = checker(...ERRORS);
    const diagnostics = editDiagnostics(undefined, types, RESOLVABLE);
    expect(await fire(diagnostics, { file_path: APP })).toEqual({});
    expect(types.requests).toEqual([]);
    const said = await diagnostics.turnEnd();
    expect(said).toContain("error TS2304");
    expect(said).not.toContain("TS6133");
    expect(types.requests.map((request) => request.files)).toEqual([[APP]]);
});

test("every TypeScript file the turn edited is checked in ONE run, and other files not at all", async () => {
    const types = checker();
    const diagnostics = editDiagnostics(undefined, types, RESOLVABLE);
    for (const file of [APP, `${WORKSPACE_ROOT}/src/b.ts`, `${WORKSPACE_ROOT}/README.md`, APP]) {
        await fire(diagnostics, { file_path: file });
    }
    expect(await diagnostics.turnEnd()).toBeUndefined();
    expect(types.requests.map((request) => request.files)).toEqual([[APP, `${WORKSPACE_ROOT}/src/b.ts`]]);
});

test("a turn that edited no TypeScript starts no compiler", async () => {
    const types = checker(...ERRORS);
    const diagnostics = editDiagnostics(undefined, types, RESOLVABLE);
    await fire(diagnostics, { file_path: `${WORKSPACE_ROOT}/README.md` });
    await fire(diagnostics, { command: "echo hi" });
    expect(await diagnostics.turnEnd()).toBeUndefined();
    expect(types.requests).toEqual([]);
});

// The agent ran its own typecheck after its last change and it passed: it has its answer, and a second compile of the
// same program would only cost the machine.
test("a typecheck the agent ran and passed after its edits settles them", async () => {
    const types = checker(...ERRORS);
    const diagnostics = editDiagnostics(undefined, types, RESOLVABLE);
    await fire(diagnostics, { file_path: APP });
    await ran(diagnostics, "cd intentic/_sandbox/sandbox && pnpm typecheck", "");
    expect(await diagnostics.turnEnd()).toBeUndefined();
    expect(types.requests).toEqual([]);
    // An edit after the proof is unproven again.
    await fire(diagnostics, { file_path: `${WORKSPACE_ROOT}/src/b.ts` });
    expect(await diagnostics.turnEnd()).toContain("TS2304");
    expect(types.requests.map((request) => request.files)).toEqual([[`${WORKSPACE_ROOT}/src/b.ts`]]);
});

test("a typecheck that failed, or a command that is no typecheck, settles nothing", async () => {
    const types = checker(...ERRORS);
    const diagnostics = editDiagnostics(undefined, types, RESOLVABLE);
    await fire(diagnostics, { file_path: APP });
    await ran(diagnostics, "npx tsc --noEmit -p tsconfig.json", "src/app.ts(12,5): error TS2304", 2);
    await ran(diagnostics, "pnpm test", "");
    expect(await diagnostics.turnEnd()).toContain("TS2304");
});

test("`lsp diag` settles the edits only when its answer names no error", async () => {
    const failing = editDiagnostics(undefined, checker(...ERRORS), RESOLVABLE);
    await fire(failing, { file_path: APP });
    await ran(failing, "lsp diag src/app.ts", "src/app.ts:12:5: error TS2304: Cannot find name 'foo'.");
    expect(await failing.turnEnd()).toContain("TS2304");
    const clean = editDiagnostics(undefined, checker(...ERRORS), RESOLVABLE);
    await fire(clean, { file_path: APP });
    await ran(clean, "lsp diag src/app.ts", "lsp: no errors in 1 file");
    expect(await clean.turnEnd()).toBeUndefined();
});

// A tracker says which files changed since a moment: read once at the turn's end, never once per command.
const tracked = (changed: readonly ShellEdit[]): ShellEditTracker & { readonly calls: string[] } => {
    const calls: string[] = [];
    return {
        calls,
        before: () => {
            calls.push("before");
        },
        changed: async () => {
            calls.push("changed");
            return changed;
        },
    };
};

test("files a command wrote are checked at the turn's end from one scan, build output left out", async () => {
    const types = checker(...ERRORS);
    const tracker = tracked([
        { path: APP, onDisk: APP },
        { path: `${WORKSPACE_ROOT}/README.md`, onDisk: `${WORKSPACE_ROOT}/README.md` },
        { path: `${WORKSPACE_ROOT}/pkg/dist/index.js`, onDisk: `${WORKSPACE_ROOT}/pkg/dist/index.js` },
    ]);
    const diagnostics = editDiagnostics(undefined, types, RESOLVABLE, tracker);
    expect(await ran(diagnostics, "sed -i s/a/b/ src/app.ts", "")).toEqual({});
    expect(await ran(diagnostics, "python3 gen.py", "")).toEqual({});
    // Marked as the turn began, nothing scanned per command.
    expect(tracker.calls).toEqual(["before"]);
    expect(await diagnostics.turnEnd()).toContain("TS2304");
    expect(tracker.calls).toEqual(["before", "changed", "before"]);
    expect(types.requests.map((request) => request.files)).toEqual([[APP]]);
});

test("no Bash hook checks anything, and none waits before a command", () => {
    const { hooks } = editDiagnostics(undefined, checker(), RESOLVABLE, tracked([]));
    expect(hooks.PreToolUse).toBeUndefined();
    expect(hooks.PostToolUse?.map((entry) => entry.matcher)).toEqual([EDIT_TOOLS, "Bash"]);
});

// Without node_modules the compiler can't resolve any import, so it would report errors the turn never caused.
test("with no installed tree the type check never runs, and the turn is not kept going to hear so", async () => {
    const types = checker(...ERRORS);
    const diagnostics = editDiagnostics(undefined, types, MISSING);
    await fire(diagnostics, { file_path: APP });
    expect(await diagnostics.turnEnd()).toBeUndefined();
    expect(types.requests).toEqual([]);
});

test("a checker that could not run (short of memory, a project that will not load) says nothing", async () => {
    const diagnostics = editDiagnostics(undefined, async () => ({ kind: "unavailable" }), RESOLVABLE);
    await fire(diagnostics, { file_path: APP });
    expect(await diagnostics.turnEnd()).toBeUndefined();
});

test("a tree missing one package still type-checks, with the cause named alongside the errors", async () => {
    const diagnostics = editDiagnostics(undefined, checker("src/app.ts:1:1: error TS2307: Cannot find module 'left-pad'."), stale("left-pad"));
    await fire(diagnostics, { file_path: APP });
    const said = await diagnostics.turnEnd();
    expect(said).toContain("error TS2307");
    expect(said).toContain("not installed (left-pad)");
});

test("a fully installed tree says nothing extra: the diagnostics stand on their own", async () => {
    const diagnostics = editDiagnostics(undefined, checker(...ERRORS), RESOLVABLE);
    await fire(diagnostics, { file_path: APP });
    expect(await diagnostics.turnEnd()).not.toContain("not installed");
});

// An anchored turn's dependencies exist only inside its namespace: the worktree's node_modules are empty mounts bound
// in over it. Checked in the agent's own names, with the compiler entered where those names are true.
test("an anchored turn is checked in its own names, by a compiler entered into its namespace", async () => {
    const types = checker();
    const diagnostics = editDiagnostics(ANCHORED, types, RESOLVABLE);
    await fire(diagnostics, { file_path: APP });
    await diagnostics.turnEnd();
    const [request] = types.requests;
    expect(request?.files).toEqual(["/work/src/app.ts"]);
    expect(request?.named("/work/src/app.ts")).toBe("/work/src/app.ts");
    // The wrapper is what runs the compiler on the far side; without it the check reads a tree with nothing in it.
    expect(request?.placement?.enter("/usr/bin/env", ["-C", "/work", "tsgo", "--noEmit"])).toEqual({
        command: "nsenter",
        // `env -u PWD -u OLDPWD` rides between the hop and the compiler: the daemon's inherited logical cwd
        // names the worktree by its /history path, where no dependency mirror is mounted (conversations/isolation.ts).
        args: ["--mount=/proc/4321/ns/mnt", "--wdns=/work", "--", "env", "-u", "PWD", "-u", "OLDPWD", "/usr/bin/env", "-C", WORKSPACE_ROOT, "tsgo", "--noEmit"],
    });
});

test("diagnostic entrants keep the issued reference, refusing stale or reconstructed generations even at a reused PID", async () => {
    const reference = registerMountEntry(62001);
    const enterFor = async (namespace: NamespaceEntryReference) => {
        const types = checker();
        const anchor = { pid: namespace.pid, cwd: WORKSPACE_ROOT, plan: PLAN, namespace, dispose: () => {} };
        const diagnostics = editDiagnostics({ plan: PLAN, anchor }, types, RESOLVABLE);
        await fire(diagnostics, { file_path: APP });
        await diagnostics.turnEnd();
        return types.requests[0]?.placement?.enter;
    };
    try {
        const enter = await enterFor(reference);
        const expected = {
            command: "nsenter",
            args: ["--mount=/proc/62001/ns/mnt", "--wdns=/work", "--", "env", "-u", "PWD", "-u", "OLDPWD", "tsgo", "--noEmit"],
        };
        expect(enter?.("tsgo", ["--noEmit"])).toEqual(expected);
        forgetNamespaceEntry(reference);
        const replacement = registerMountEntry(reference.pid);
        try {
            expect(() => enter?.("tsgo", ["--noEmit"])).toThrow("namespace anchor 62001 reference is not registered");
            const reconstructed = await enterFor({ ...replacement });
            expect(() => reconstructed?.("tsgo", ["--noEmit"])).toThrow("namespace anchor 62001 reference is not registered");
            expect((await enterFor(replacement))?.("tsgo", ["--noEmit"])).toEqual(expected);
        } finally {
            forgetNamespaceEntry(replacement);
        }
    } finally {
        forgetNamespaceEntry(reference);
    }
});

// No namespace was built, so the worktree is reachable directly; the report comes back in the names the agent uses.
test("an uncheckpointed turn is checked on the worktree path and answered in the agent's names", async () => {
    const types = checker();
    const diagnostics = editDiagnostics(UNANCHORED, types, RESOLVABLE);
    await fire(diagnostics, { file_path: APP });
    await diagnostics.turnEnd();
    expect(types.requests[0]?.files).toEqual(["/history/worktrees/c1/src/app.ts"]);
    expect(types.requests[0]?.placement).toBeUndefined();
    expect(types.requests[0]?.named("/history/worktrees/c1/src/app.ts")).toBe("/work/src/app.ts");
});

// A check is the conversation's work, counted on its card on /agents: the hooks name it to both checkers, which stamp
// the processes they start with it.
test("every check the hooks ask for names the conversation whose work it is", async () => {
    const types = checker();
    const python: DiagRequest[] = [];
    const diagnostics = editDiagnostics(UNANCHORED, types, RESOLVABLE, undefined, [], async (request) => {
        python.push(request);
        return { kind: "checked", lines: [] };
    }, "conv-a");
    await fire(diagnostics, { file_path: APP });
    await fire(diagnostics, { file_path: `${WORKSPACE_ROOT}/src/tool.py` });
    await diagnostics.turnEnd();
    expect(types.requests.map((request) => request.owner)).toEqual(["conv-a"]);
    expect(python.map((request) => request.owner)).toEqual(["conv-a"]);
    const unowned = checker();
    const nobody = editDiagnostics(UNANCHORED, unowned, RESOLVABLE);
    await fire(nobody, { file_path: APP });
    await nobody.turnEnd();
    expect(unowned.requests.map((request) => request.owner)).toEqual([undefined]);
});

test("the turn's end asks once for what it has: a second Stop with nothing new edited starts nothing", async () => {
    const types = checker(...ERRORS);
    const diagnostics = editDiagnostics(undefined, types, RESOLVABLE);
    await fire(diagnostics, { file_path: APP });
    expect(await diagnostics.turnEnd()).toContain("TS2304");
    expect(await diagnostics.turnEnd()).toBeUndefined();
    expect(types.requests).toHaveLength(1);
});

test("the edit reviewers still read every edit as it lands", async () => {
    const reviewed: string[] = [];
    const diagnostics = editDiagnostics(undefined, checker(), RESOLVABLE, undefined, [
        async (file, how) => {
            reviewed.push(`${file} ${how}`);
            return "lint: 1 new problem";
        },
    ]);
    expect(contextOf(await fire(diagnostics, { file_path: APP }))).toBe("lint: 1 new problem");
    expect(reviewed).toEqual([`${APP} this edit`]);
});

// Drives the python half through a fake runner: what's tested is the hook's contract, not what ruff or pyright think.
// Real tools are exercised in python-diagnostics.integration.test.ts.

const PY = `${WORKSPACE_ROOT}/app/main.py`;

const pythonHooks = (pythonDiag: DiagRunner) => editDiagnostics(undefined, checker(), RESOLVABLE, undefined, [], pythonDiag);

test("a python edit is checked by the python runner as it lands, and reported as python", async () => {
    const seen: string[] = [];
    const diagnostics = pythonHooks(async ({ file }) => {
        seen.push(file);
        return { kind: "checked", lines: [`${file}:2:12: error F821: Undefined name \`x\``] };
    });
    const context = contextOf(await fire(diagnostics, { file_path: PY }));
    expect(seen).toEqual([PY]);
    expect(context).toContain(`Python diagnostics for ${PY} after this edit:`);
    expect(context).toContain("error F821");
    expect(context).toContain("Fix the errors this edit introduced before finishing.");
});

test("the qualification a half-run check carries rides with its findings, and is said once", async () => {
    const note = "Note: this sandbox has no `pyright`, so the type half of this check did not run.";
    const diagnostics = pythonHooks(async ({ file }) => ({ kind: "checked", lines: [`${file}:1:1: error F821: Undefined name \`x\``], note }));
    expect(contextOf(await fire(diagnostics, { file_path: PY }))).toContain(note);
    // Same file, same errors, and the note already told: there is nothing new to say.
    expect(await fire(diagnostics, { file_path: PY })).toEqual({});
});

test("a clean python file still says what did not run, because silence would claim more than was checked", async () => {
    const note = "Note: no `.venv` was found above this file, so imports were not resolved.";
    const diagnostics = pythonHooks(async () => ({ kind: "checked", lines: [], note }));
    expect(contextOf(await fire(diagnostics, { file_path: PY }))).toBe(note);
    expect(await fire(diagnostics, { file_path: PY })).toEqual({});
});

test("a python check that could not run says so, once, and never reads as a clean file", async () => {
    const diagnostics = pythonHooks(async () => ({ kind: "unavailable" }));
    expect(contextOf(await fire(diagnostics, { file_path: PY }))).toContain("Python diagnostics are unavailable for this edit");
    expect(await fire(diagnostics, { file_path: PY })).toEqual({});
});

test("a python file is never handed to the TypeScript check", async () => {
    const types = checker(...ERRORS);
    const diagnostics = editDiagnostics(undefined, types, RESOLVABLE, undefined, [], async () => ({ kind: "checked", lines: [] }));
    await fire(diagnostics, { file_path: PY });
    expect(await diagnostics.turnEnd()).toBeUndefined();
    expect(types.requests).toEqual([]);
});
