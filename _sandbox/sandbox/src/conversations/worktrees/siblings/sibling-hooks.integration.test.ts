import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookEvent, HookInput } from "@anthropic-ai/claude-agent-sdk";
import type { IsolationPlan, TurnPlacement } from "../isolation.js";
import { siblingOpener, siblingRepoHooks } from "./sibling-hooks.js";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) {
        await cleanup();
    }
});

// A running turn that reads `beta` and `web` from main, with an opener that checks them out as the daemon does: the
// checkout's own copy of `a.ts` written now, and the plan's sibling gone.
const turn = async (open?: (repos: readonly string[]) => Promise<void>) => {
    const dir = await mkdtemp(join(tmpdir(), "intentic-sibling-hooks-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const [root, worktree] = [join(dir, "work"), join(dir, "wt")];
    const long = new Date("2026-01-01T00:00:00Z");
    for (const file of ["a.ts", "b.ts"]) {
        await mkdir(join(root, "beta"), { recursive: true });
        await writeFile(join(root, "beta", file), `${file} on main\n`);
        await utimes(join(root, "beta", file), long, long);
    }
    const siblings = new Map<string, string | undefined>([["beta", undefined], ["web", undefined]]);
    const plan: IsolationPlan = { root, worktree, mirrors: [], overlays: join(dir, "overlays"), siblings, fence: undefined };
    const opened: string[][] = [];
    cleanups.push(
        siblingOpener(worktree, async (repos) => {
            await open?.(repos);
            opened.push([...repos]);
            for (const repo of repos) {
                await mkdir(join(worktree, repo), { recursive: true });
                await writeFile(join(worktree, repo, "a.ts"), "a.ts on main\n");
                await writeFile(join(worktree, repo, "b.ts"), "b.ts, moved on\n");
                siblings.delete(repo);
            }
        }),
    );
    const placement: TurnPlacement = { plan, anchor: { pid: 1, cwd: root, plan, dispose: () => {} } };
    const hooks = siblingRepoHooks(placement);
    // Every hook of the event whose matcher takes the tool, as the CLI runs them.
    const fire = async (event: HookEvent, tool: string, input: Record<string, unknown>): Promise<unknown[]> => {
        const matching = (hooks[event] ?? []).filter(({ matcher }) => new RegExp(`^(?:${matcher ?? ""})$`, "u").test(tool));
        const given = { hook_event_name: event, tool_name: tool, tool_use_id: "t1", cwd: root, session_id: "s", ...input } as unknown as HookInput;
        return Promise.all(matching.flatMap((each) => each.hooks).map((hook) => hook(given, "t1", { signal: new AbortController().signal })));
    };
    return { root, worktree, plan, placement, opened, fire, long };
};

test("an edit in a sibling checks it out first, and the file it read there keeps its time unless main's moved on", async () => {
    const { root, worktree, opened, fire, long } = await turn();
    expect(await fire("PreToolUse", "Edit", { tool_input: { file_path: join(root, "alpha", "x.ts") } })).toEqual([{}]);
    expect(opened).toEqual([]);
    expect(await fire("PreToolUse", "Edit", { tool_input: { file_path: join(root, "beta", "a.ts") } })).toEqual([{}]);
    expect(opened).toEqual([["beta"]]);
    expect((await stat(join(worktree, "beta", "a.ts"))).mtime).toEqual(long);
    // The next edit there finds it open, its own file compared the same way.
    expect(await fire("PreToolUse", "Write", { tool_input: { file_path: join(root, "beta", "b.ts"), content: "" } })).toEqual([{}]);
    expect(await fire("PreToolUse", "NotebookEdit", { tool_input: { notebook_path: join(root, "beta", "new.ipynb") } })).toEqual([{}]);
    expect(opened).toEqual([["beta"]]);
    expect((await stat(join(worktree, "beta", "b.ts"))).mtime).not.toEqual(long);
});

test("an edit in a sibling that cannot be checked out is refused with why", async () => {
    const { root, fire } = await turn(async () => {
        throw new Error("the disk is full");
    });
    expect(await fire("PreToolUse", "Edit", { tool_input: { file_path: join(root, "web", "x.ts") } })).toEqual([
        {
            hookSpecificOutput: {
                hookEventName: "PreToolUse",
                permissionDecision: "deny",
                permissionDecisionReason: "web is read-only in this conversation and could not be checked out for it: the disk is full",
            },
        },
    ]);
});

test("a command that writes in a sibling checks it out first; one that reads there does not", async () => {
    const { root, opened, fire } = await turn();
    await fire("PreToolUse", "Bash", { tool_input: { command: `cat ${root}/beta/a.ts` } });
    expect(opened).toEqual([]);
    await fire("PreToolUse", "Bash", { tool_input: { command: "touch new.ts" }, cwd: join(root, "web") });
    expect(opened).toEqual([["web"]]);
});

test("a write the command's words hid is refused by the mount, and the refusal checks the repository out", async () => {
    const { opened, fire } = await turn();
    const command = "node scripts/generate.mjs";
    expect(await fire("PreToolUse", "Bash", { tool_input: { command } })).toEqual([{}]);
    // The terminal wrapper's words by the time it ends, not the agent's.
    const response = (stderr: string) => ({ tool_input: { command: "tmux-run -f /tmp/x/line s" }, tool_response: { stdout: "", stderr } });
    expect(await fire("PostToolUse", "Bash", response("ENOENT: no such file or directory, open 'web/x'"))).toEqual([{}]);
    expect(await fire("PostToolUse", "Bash", response("EROFS: read-only file system, open '/etc/x'"))).toEqual([{}]);
    expect(opened).toEqual([]);
    expect(await fire("PostToolUse", "Bash", response("EROFS: read-only file system, open 'web/generated.ts'"))).toEqual([
        {
            hookSpecificOutput: {
                hookEventName: "PostToolUse",
                additionalContext: "web was read-only in this conversation until now. It has a checkout of its own as of this command, which did not write to it.",
            },
        },
    ]);
    expect(opened).toEqual([["web"]]);
    // A failed call and the code tool say it in their own shapes.
    await fire("PostToolUseFailure", "mcp__code__run", { tool_input: { code: "write('beta/x')" }, error: "Error: EROFS: read-only file system" });
    expect(opened).toEqual([["web"], ["beta"]]);
});

test("a turn with no namespace, in a sandbox or with no sibling in view has none of these hooks", async () => {
    const { plan, placement } = await turn();
    expect(siblingRepoHooks(undefined)).toEqual({});
    expect(siblingRepoHooks({ plan })).toEqual({});
    const fence = { folders: [""], hidden: [], sessions: "", gitPointers: [] };
    expect(siblingRepoHooks({ ...placement, plan: { ...plan, fence } })).toEqual({});
    expect(siblingRepoHooks({ ...placement, plan: { ...plan, siblings: new Map() } })).toEqual({});
});
