import { HISTORY_ROOT, WORKSPACE_ROOT } from "@intentic/constants";
import type { HookCallbackMatcher, HookEvent, HookInput } from "@anthropic-ai/claude-agent-sdk";
import type { IsolationPlan } from "./isolation.js";
import { redirectCommand, worktreeRedirectHooks } from "./worktree-redirect.js";

const plan: IsolationPlan = {
    worktree: `${HISTORY_ROOT}/worktrees/abc`,
    root: WORKSPACE_ROOT,
    mirrors: ["node_modules", "intentic/node_modules", "intentic/_editor/web/node_modules", "intentic/_editor/web/dist"],
    overlays: `${HISTORY_ROOT}/overlays/abc`,
    fence: undefined,
};

// The tool input a PreToolUse hook returns, or undefined if it declined to rewrite anything.
const rewritten = async (
    toolName: string,
    toolInput: Record<string, unknown>,
    hooks: Partial<Record<HookEvent, HookCallbackMatcher[]>> = worktreeRedirectHooks(plan),
): Promise<Record<string, unknown> | undefined> => {
    const hook = hooks.PreToolUse?.[0]?.hooks[0];
    const result = await hook?.(
        { hook_event_name: "PreToolUse", tool_name: toolName, tool_input: toolInput, session_id: "s" } as unknown as HookInput,
        undefined,
        { signal: new AbortController().signal },
    );
    return (result as { hookSpecificOutput?: { updatedInput?: Record<string, unknown> } } | undefined)?.hookSpecificOutput?.updatedInput;
};

test("every built-in that takes a path as structured input is redirected, under its own field name", async () => {
    expect(await rewritten("Edit", { file_path: "/work/intentic/x.ts", old_string: "a", new_string: "b" })).toEqual({
        file_path: "/history/worktrees/abc/intentic/x.ts",
        old_string: "a",
        new_string: "b",
    });
    expect((await rewritten("Write", { file_path: "/work/new.ts", content: "x" }))?.["file_path"]).toBe("/history/worktrees/abc/new.ts");
    expect((await rewritten("NotebookEdit", { notebook_path: "/work/n.ipynb" }))?.["notebook_path"]).toBe("/history/worktrees/abc/n.ipynb");
    // Readers and searchers are redirected too: an edit in the worktree must not be read back from the main tree.
    expect((await rewritten("Read", { file_path: "/work/intentic/x.ts" }))?.["file_path"]).toBe("/history/worktrees/abc/intentic/x.ts");
    expect((await rewritten("Grep", { pattern: "x", path: "/work/intentic" }))?.["path"]).toBe("/history/worktrees/abc/intentic");
});

test("a call that needs no redirect is passed through untouched", async () => {
    // Already in the worktree, outside the root, in a shared subtree, or carrying no path at all.
    expect(await rewritten("Read", { file_path: "/history/worktrees/abc/intentic/x.ts" })).toBeUndefined();
    expect(await rewritten("Read", { file_path: "/tmp/x.ts" })).toBeUndefined();
    expect(await rewritten("Read", { file_path: "/work/node_modules/x" })).toBeUndefined();
    expect(await rewritten("Grep", { pattern: "x" })).toBeUndefined();
    // A tool with no path field of its own must never be touched by the matcher.
    expect(await rewritten("Bash", { command: "ls /work" })).toBeUndefined();
});

test("a shell command has each of its main-root paths rewritten, and nothing else", () => {
    expect(redirectCommand("cd /work/intentic && ./node_modules/.bin/vitest run", plan)).toBe(
        "cd /history/worktrees/abc/intentic && ./node_modules/.bin/vitest run",
    );
    // Several paths in one line, including a quoted one and one followed by shell punctuation.
    expect(redirectCommand(`cp "/work/a.ts" /work/b.ts; ls /work`, plan)).toBe(
        `cp "/history/worktrees/abc/a.ts" /history/worktrees/abc/b.ts; ls /history/worktrees/abc`,
    );
    // Carve-outs and look-alikes hold inside a command string exactly as they do for a structured path.
    expect(redirectCommand("/work/intentic/node_modules/.bin/tsgo -p /work/intentic/tsconfig.json", plan)).toBe(
        "/work/intentic/node_modules/.bin/tsgo -p /history/worktrees/abc/intentic/tsconfig.json",
    );
    expect(redirectCommand("grep -r x /mnt/intentic-main/intentic", plan)).toBe("grep -r x /mnt/intentic-main/intentic");
    expect(redirectCommand("echo networking", plan)).toBe("echo networking");
});

// A heredoc body is a file being written through the shell, not a path the command acts on.
test("a heredoc body is left alone: its workspace paths are content, not targets", () => {
    const doc = ["cat > notes.md <<'EOF'", "The daemon serves /work to every agent.", "EOF", "cd /work/intentic"].join("\n");
    const out = redirectCommand(doc, plan);
    expect(out).toContain("The daemon serves /work to every agent.");
    expect(out).toContain("cd /history/worktrees/abc/intentic");
});

test("heredoc detection covers the forms agents actually write", () => {
    // Forms covered:
    // - unquoted delimiter
    // - indented terminator (`<<-`)
    // - a second heredoc later in the command
    // - the command word before the body still rewritten
    // path-literals: content, the text under test, not a path the test builds.
    const unquoted = ["python3 /work/x.py <<EOF", "path = '/work/a'", "EOF"].join("\n");
    expect(redirectCommand(unquoted, plan)).toBe(["python3 /history/worktrees/abc/x.py <<EOF", "path = '/work/a'", "EOF"].join("\n"));
    const indented = ["cat <<-'END'", "\t/work/b", "\tEND", "ls /work/c"].join("\n");
    expect(redirectCommand(indented, plan)).toContain("\t/work/b");
    expect(redirectCommand(indented, plan)).toContain("ls /history/worktrees/abc/c");
    // An unterminated heredoc protects everything after it rather than guessing where the body ended.
    expect(redirectCommand(["cat <<'EOF'", "/work/d"].join("\n"), plan)).toContain("/work/d");
});
