import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import { syncHookOutput } from "../../run/harness/harness-hooks.testing.js";
import { dependencyDirForCommand, depsNoticeHooks } from "./agent-deps.js";

type Issue = Awaited<ReturnType<Parameters<typeof depsNoticeHooks>[0]>>;

// The hooks over a tree probe answering `answer`, and how often the tree was walked: not re-asking is half of this.
const over = (answer: (command: string) => Issue, canInstall = true) => {
    const walks: string[] = [];
    const hooks = depsNoticeHooks(async (command) => {
        walks.push(command);
        return answer(command);
    }, canInstall);
    const told = async (output: string, command = "pnpm test"): Promise<string | undefined> => {
        // SAFETY: the fields of the SDK's hook input this hook reads.
        const input = {
            hook_event_name: "PostToolUse",
            tool_name: "Bash",
            tool_input: { command },
            tool_response: { stdout: "", stderr: output },
            tool_use_id: "t1",
        } as HookInput;
        const result = syncHookOutput(await hooks.PostToolUse![0]!.hooks[0]!(input, "t1", { signal: new AbortController().signal }));
        // SAFETY: a PostToolUse hook's own output shape.
        return (result.hookSpecificOutput as { additionalContext?: string } | undefined)?.additionalContext;
    };
    return { told, walks };
};
const missing = (...names: string[]) => over(() => ({ dir: "app", state: "stale", names }));

test.each([
    ["vue", `Error: Cannot find module 'vue'`],
    ["vue", `Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'vue' imported from /work/app/src/main.ts`],
    ["vue", `src/main.ts(1,18): error TS2307: Cannot find module 'vue' or its corresponding type declarations.`],
    ["vue", `[vite]: Rollup failed to resolve import "vue/dist/vue.esm-bundler.js" from "src/main.ts"`],
    ["vue", `Failed to resolve import "vue" from "src/main.ts". Does the file exist?`],
    ["@intentic/sandbox-contract", `Cannot find module '@intentic/sandbox-contract/chores'`],
])("a command that failed on a package the tree lacks is told so, naming %s: %s", async (name, output) => {
    expect(await missing(name).told(output)).toStartWith(`\`${name}\` is declared`);
});

test.each([
    ["the tree has that package", `Error: Cannot find module 'vuee'`, "pnpm test", 1],
    ["a relative path is never a dependency", `Error: Cannot find module './helpres.js'`, "pnpm test", 0],
    ["the command failed for another reason", "3 tests failed: expected 2 to be 3", "pnpm test", 0],
    ["a search of a build log only quotes it", `Cannot find module 'vue'`, "rg 'Cannot find module' build.log", 0],
])("nothing is said when %s", async (_why, output, command, walks) => {
    const tree = missing("vue");
    expect(await tree.told(output, command)).toBeUndefined();
    expect(tree.walks).toHaveLength(walks);
});

test("a package is told once and the tree walked once per command, whatever the answer", async () => {
    const lacking = missing("vue");
    expect(await lacking.told(`Cannot find module 'vue'`)).toContain("not installed");
    expect(await lacking.told(`Cannot find module 'vue'`)).toBeUndefined();
    expect(lacking.walks).toHaveLength(1);
    const healthy = over(() => undefined);
    await healthy.told(`Cannot find module 'vuee'`);
    await healthy.told(`Cannot find module 'vuee'`);
    expect(healthy.walks).toHaveLength(1);
});

test("a negative answer for one command does not hide a later failure in another project", async () => {
    const tree = over((command) => (command.includes("cd app") ? { dir: "app", state: "stale", names: ["vue"] } : undefined));
    expect(await tree.told(`Cannot find module 'vue'`)).toBeUndefined();
    expect(await tree.told(`Cannot find module 'vue'`, "cd app && pnpm test")).toContain("not installed");
});

test("a tree that cannot be read says nothing, and is asked again", async () => {
    const tree = over(() => {
        throw new Error("EACCES");
    });
    expect(await tree.told(`Cannot find module 'vue'`)).toBeUndefined();
    await tree.told(`Cannot find module 'vue'`);
    expect(tree.walks).toHaveLength(2);
});

test("a never-installed project is offered the install only where the role may install", async () => {
    const setup = { dir: "app", state: "needs-setup", names: ["vue"] } as const;
    expect(await over(() => setup).told(`Cannot find module 'vue'`)).toContain("mcp__deps__install");
    expect(await over(() => setup, false).told(`Cannot find module 'vue'`)).not.toContain("mcp__deps__install");
});

test.each([
    ["", "cd app && pnpm test", "app"],
    ["app/src", "cd ../.. && pnpm test", ""],
    ["app", "cd /work/other && pnpm test", "other"],
    ["app", "cd ../../outside && pnpm test", "app"],
    ["app", "cd /tmp && pnpm test", "app"],
])("from %p, `%s` is a run of project %p", (start, command, dir) => {
    expect(dependencyDirForCommand(start, "/work", command)).toBe(dir);
});
