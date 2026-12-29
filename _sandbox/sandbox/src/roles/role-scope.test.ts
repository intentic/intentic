import { homedir } from "node:os";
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
    cwd: string = ROOT,
): Promise<string | undefined> => {
    const hook = hooks.PreToolUse?.[0]?.hooks[0];
    if (hook === undefined) {
        throw new Error("no PreToolUse hook was wired");
    }
    const result = await hook({ hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, cwd } as unknown as HookInput, undefined, {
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

test.each<[what: string, held: Held, fence: Fence, tool: string, input: Record<string, unknown>, refusal: string | undefined]>([
    ["a file inside", WEB, undefined, "Read", { file_path: "/work/apps/web/src/main.ts" }, undefined],
    ["a relative path inside", WEB, undefined, "Edit", { file_path: "apps/web/package.json" }, undefined],
    ["a file outside, told where it may work", WEB, undefined, "Write", { file_path: "/work/apps/api/secret.ts" }, "apps/web"],
    ["a sibling sharing the prefix", WEB, undefined, "Read", { file_path: "/work/apps/web2/main.ts" }, "apps/web2"],
    // Answered by the container, not this setting.
    ["a path outside the workspace", WEB, undefined, "Read", { file_path: "/tmp/scratch.txt" }, undefined],
    // A search that names no path covers the folder it runs in: 2026-12-29, this was let through as already in scope, and a
    // Grep of the whole workspace returned the lines of every folder the role was kept out of.
    ["a search with no path, from the root", WEB, undefined, "Grep", { pattern: "todo" }, "Search one of its folders by path: /work/apps/web."],
    ["a search with a blank path, from the root", WEB, undefined, "Grep", { pattern: "todo", path: "" }, "apps/web"],
    ["a search from above the workspace", WEB, undefined, "Grep", { pattern: "todo", path: "/" }, "apps/web"],
    ["a search beside the workspace", WEB, undefined, "Grep", { pattern: "todo", path: "/tmp" }, undefined],
    // The folder a glob names: the segments before its first wildcard.
    ["a glob of an inside folder, from the root", WEB, undefined, "Glob", { pattern: "apps/web/**/*.ts" }, undefined],
    ["a glob of an outside folder", WEB, undefined, "Glob", { pattern: "apps/api/**" }, "apps/api"],
    ["a glob in the tool's own path", WEB, undefined, "Glob", { pattern: "**/*.ts", path: "apps/web" }, undefined],
    ["a glob naming one outside file", WEB, undefined, "Glob", { pattern: "apps/api/secret.ts" }, "apps/api/secret.ts"],
    ["an absolute glob of the folder", WEB, undefined, "Glob", { pattern: "/work/apps/web/*.ts" }, undefined],
    ["an absolute glob whose wildcard could name the workspace", WEB, undefined, "Glob", { pattern: "/wor?/apps/api/*" }, "apps/web"],
    ["an absolute glob beside the workspace", WEB, undefined, "Glob", { pattern: "/tmp/scratch/**" }, undefined],
    ["a glob of every folder", WEB, undefined, "Glob", { pattern: "**/*.ts" }, "apps/web"],
    ["a glob of several folders", WEB, undefined, "Glob", { pattern: "{apps/web,apps/api}/**" }, "apps/web"],
    ["a glob of a name at any depth, from the root", WEB, undefined, "Glob", { pattern: "apps" }, "apps/web"],
    // Other names for a folder, which the CLI opens as readily (checked against 0.3.358).
    ["a path through a process's own root", WEB, undefined, "Read", { file_path: "/proc/self/root/work/apps/api/secret.ts" }, "apps/web"],
    ["a path through a process's own folder", WEB, undefined, "Read", { file_path: "/proc/self/cwd/apps/api/secret.ts" }, "apps/web"],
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
    ["a search of everything, sandbox changes withheld", NO_SANDBOX, undefined, "Grep", { pattern: "todo" }, undefined],
])("%s", async (_what, held, fence, tool, input, refusal) => {
    const answer = await attempt(roleScopeHooks(scopeFor(held, fence)!), tool, input);
    expect(answer).toEqual(refusal === undefined ? undefined : expect.stringContaining(refusal));
});

// A path is read from the folder the call runs in, which for a role that starts in a folder is not the workspace's root.
test.each<[what: string, tool: string, input: Record<string, unknown>, refusal: string | undefined]>([
    ["a search with no path", "Grep", { pattern: "todo" }, undefined],
    ["a relative path that climbs out", "Grep", { pattern: "todo", path: "../api" }, "apps/api"],
    ["a relative path that stays inside", "Grep", { pattern: "todo", path: "src" }, undefined],
    ["an absolute glob", "Glob", { pattern: "/work/apps/api/**", path: "/work/apps/web" }, "apps/api"],
    ["a glob that climbs", "Glob", { pattern: "../api/*" }, "apps/api"],
    ["a glob that climbs past a wildcard", "Glob", { pattern: "*/../../api/*" }, "apps/web"],
    // The spellings the CLI itself reads as another path (checked against 0.3.358).
    ["a path under the home folder", "Grep", { pattern: "todo", path: `~/${"../".repeat(homedir().split("/").length - 1)}work/apps/api` }, "apps/api"],
    ["a path with a space before it", "Grep", { pattern: "todo", path: " ../api" }, "apps/api"],
])("from inside the folder: %s", async (_what, tool, input, refusal) => {
    const answer = await attempt(roleScopeHooks(scopeFor(WEB)!), tool, input, "/work/apps/web");
    expect(answer).toEqual(refusal === undefined ? undefined : expect.stringContaining(refusal));
});
