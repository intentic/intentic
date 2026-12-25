import type { HookCallbackMatcher, HookEvent, HookInput } from "@anthropic-ai/claude-agent-sdk";
import type { Fence } from "@intentic/sandbox-contract/policy/fence-paths";
import type { ToolCeiling } from "@intentic/sandbox-contract/schemas/tool-ceiling";
import { roleScopeHooks, roleScopeOf } from "./role-scope.js";
import { capRole, turnRole } from "./roles.js";

const ROOT = "/work";

// What the role's access holds it to (an access profile listing it): the folders its areas come to, and the ceiling on
// its tools. `fence` is what the conversation was born with (its starter's own); undefined is an unfenced member.
interface Held {
    readonly folders?: Fence;
    readonly ceiling?: ToolCeiling;
}
const scopeFor = (held: Held, fence?: Fence) =>
    roleScopeOf(
        capRole(turnRole({ roles: [{ id: "support", capabilities: [] }], actsAs: "support", unattended: true, fence, roleFence: held.folders }), held.ceiling),
        ROOT,
    );

// Drives the PreToolUse hook like the SDK does; returns the refusal reason, or undefined for allowed.
const attempt = async (
    hooks: Partial<Record<HookEvent, HookCallbackMatcher[]>>,
    tool: string,
    input: Record<string, unknown>,
): Promise<string | undefined> => {
    const hook = hooks.PreToolUse?.[0]?.hooks[0];
    if (hook === undefined) {
        throw new Error("no PreToolUse hook was wired");
    }
    const result = await hook({ hook_event_name: "PreToolUse", tool_name: tool, tool_input: input } as unknown as HookInput, undefined, {
        signal: new AbortController().signal,
    });
    const output = (result as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } }).hookSpecificOutput;
    return output?.permissionDecision === "deny" ? output.permissionDecisionReason : undefined;
};

test("a role held to no folder and with full sandbox access asks for no scope", () => {
    expect(scopeFor({})).toBeUndefined();
});

const NO_SANDBOX: Held = { ceiling: { sandbox: false } };
const WEB: Held = { folders: ["apps/web"] };
const ELSEWHERE = "sandbox's own configuration";

test.each<[string, Held, Fence, string, Record<string, unknown>, string | undefined]>([
    ["a file inside", WEB, undefined, "Read", { file_path: "/work/apps/web/src/main.ts" }, undefined],
    ["a relative path inside", WEB, undefined, "Edit", { file_path: "apps/web/package.json" }, undefined],
    ["a file outside, told where it may work", WEB, undefined, "Write", { file_path: "/work/apps/api/secret.ts" }, "apps/web"],
    ["a sibling sharing the prefix", WEB, undefined, "Read", { file_path: "/work/apps/web2/main.ts" }, "apps/web2"],
    // Answered by the container, not this setting.
    ["a path outside the workspace", WEB, undefined, "Read", { file_path: "/tmp/scratch.txt" }, undefined],
    ["a search with no path", WEB, undefined, "Grep", { pattern: "todo" }, undefined],
    // A fenced person cannot ask an unfenced role to fetch a file for them.
    ["a role with no folder, inside its conversation's fence", {}, ["apps/web"], "Read", { file_path: "/work/apps/web/main.ts" }, undefined],
    ["a role with no folder, outside its conversation's fence", {}, ["apps/web"], "Read", { file_path: "/work/apps/api/secret.ts" }, "apps/web"],
    ["a role's wider folder does not widen the fence", { folders: ["apps"] }, ["apps/web"], "Read", { file_path: "/work/apps/api/main.ts" }, "apps/web"],
    ["a role's folder narrows the fence", WEB, ["apps"], "Read", { file_path: "/work/apps/api/main.ts" }, "apps/web"],
    // Every granted area deleted, or an area file that will not parse: a real fence, not the absence of one.
    ["a fence of no folder", {}, [], "Read", { file_path: "/work/apps/web/main.ts" }, "no folder of this workspace"],
    // `..stash` only looks like a climb; a string-prefix check read it as outside the workspace and waved it through.
    ["a name starting with two dots", {}, ["app"], "Write", { file_path: "/work/..stash/a.md" }, "..stash/a.md"],
    ["the same, climbed to", {}, ["app"], "Write", { file_path: "/work/app/../..stash/a.md" }, "app"],
    ["the sandbox's config", NO_SANDBOX, undefined, "Write", { file_path: "/work/.intentic/config/settings.json" }, ELSEWHERE],
    ["the public outbox", NO_SANDBOX, undefined, "Edit", { file_path: "/work/public/..x" }, ELSEWHERE],
    ["an ordinary file, sandbox changes withheld", NO_SANDBOX, undefined, "Write", { file_path: "/work/apps/web/main.ts" }, undefined],
    // The switch is "change", not "know about".
    ["reading the sandbox's config", NO_SANDBOX, undefined, "Read", { file_path: "/work/.intentic/config/settings.json" }, undefined],
])("%s", async (_what, held, fence, tool, input, refusal) => {
    const answer = await attempt(roleScopeHooks(scopeFor(held, fence)!), tool, input);
    expect(answer).toEqual(refusal === undefined ? undefined : expect.stringContaining(refusal));
});
