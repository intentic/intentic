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
const scopeFor = (held: Held, fence?: Fence, place?: Parameters<typeof roleScopeOf>[2]) =>
    roleScopeOf(
        capRole(turnRole({ roles: [{ id: "support", capabilities: [] }], actsAs: "support", unattended: true, fence, roleFence: held.folders }), held.ceiling),
        ROOT,
        place,
    );

// The Claude session the calls below are made in.
const SESSION = "0a1b2c3d-1111-4222-8333-444455556666";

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
    const result = await hook(
        { hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, cwd, session_id: SESSION } as unknown as HookInput,
        undefined,
        {
            signal: new AbortController().signal,
        },
    );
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
    ["a search beside the workspace", WEB, undefined, "Grep", { pattern: "todo", path: "/tmp/scratch" }, undefined],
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
    ["a file a process holds open", WEB, undefined, "Read", { file_path: "/proc/4021/fd/17" }, "apps/web"],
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
    ["another session's transcript under it", "Read", { file_path: "~/.claude/projects/-work/1.jsonl" }, "apps/web"],
    ["a path with a space before it", "Grep", { pattern: "todo", path: " ../api" }, "apps/api"],
])("from inside the folder: %s", async (_what, tool, input, refusal) => {
    const answer = await attempt(roleScopeHooks(scopeFor(WEB)!), tool, input, "/work/apps/web");
    expect(answer).toEqual(refusal === undefined ? undefined : expect.stringContaining(refusal));
});

// 2026-12-29: a path outside the workspace was not judged, and the machine holds the workspace again there: each
// conversation's checkout and transcript on the history volume, and what the runtimes keep of the files they read.
const UUID = "9f1c7c1e-6f0e-4b39-9f0a-1d2e3f405162";
const OTHER = "77777777-1111-4222-8333-444455556666";
const CLAUDE = `${homedir()}/.claude`;
const RAW = "/history/logs/raw-output";
const OWN = "/history/worktrees/own-1a2b";
const HANDED = "/history/overlays/own-1a2b/sandbox-0f/tmp";

const PLACE: Parameters<typeof roleScopeOf>[2] = {
    checkout: { root: ROOT, worktree: OWN, mirrors: [] },
    copies: { history: "/history", auth: "/agent-auth", conversationId: "own-1a2b", handed: [HANDED] },
};

test.each<[what: string, tool: string, input: Record<string, unknown>, judged: "refused" | "allowed"]>([
    ["another conversation's checkout", "Read", { file_path: "/history/worktrees/other-9z/apps/web/a.ts" }, "refused"],
    ["a search of it", "Grep", { pattern: "x", path: "/history/worktrees/other-9z" }, "refused"],
    ["a glob of it", "Glob", { pattern: "/history/worktrees/other-9z/**/*.md" }, "refused"],
    ["a glob of every checkout", "Glob", { pattern: "/history/worktrees/*/apps/web/*" }, "refused"],
    ["a listing of the checkouts", "LS", { path: "/history/worktrees" }, "refused"],
    ["a change to it", "Write", { file_path: "/history/worktrees/other-9z/apps/web/a.ts" }, "refused"],
    ["a checkout whose name begins like this one's", "Read", { file_path: `${OWN}2/apps/web/a.ts` }, "refused"],
    ["a transcript", "Read", { file_path: "/history/conversations/other-9z/transcript.jsonl" }, "refused"],
    ["this conversation's own transcript", "Read", { file_path: "/history/conversations/own-1a2b/transcript.jsonl" }, "refused"],
    ["the history volume by a climb", "Read", { file_path: "/tmp/../history/blobs/ab/cd" }, "refused"],
    ["a search of the history volume", "Grep", { pattern: "x", path: "/history" }, "refused"],
    // Its own checkout is the workspace, by whichever name.
    ["a folder of its own, in its own checkout", "Read", { file_path: `${OWN}/apps/web/a.ts` }, "allowed"],
    ["another folder of its own checkout", "Read", { file_path: `${OWN}/apps/api/a.ts` }, "refused"],
    // What the daemon handed this turn.
    ["the whole of a tool's answer, kept for this conversation", "Read", { file_path: `${RAW}/mcp-own-1a2b-${UUID}.log` }, "allowed"],
    ["one kept for another", "Read", { file_path: `${RAW}/mcp-other-9z-${UUID}.log` }, "refused"],
    ["one kept for a conversation whose name goes on from this one's", "Read", { file_path: `${RAW}/mcp-own-1a2b-c-${UUID}.log` }, "refused"],
    ["one kept for nobody by name", "Read", { file_path: `${RAW}/mcp-${UUID}.log` }, "refused"],
    ["what a command of this session printed", "Grep", { pattern: "x", path: `${RAW}/agent-0a1b2c3d-%12.log` }, "allowed"],
    ["this session's terminal", "Read", { file_path: "/history/logs/terminals/agent-0a1b2c3d-%12.log" }, "allowed"],
    ["another session's terminal", "Read", { file_path: "/history/logs/terminals/agent-77777777-%12.log" }, "refused"],
    ["what setting its checkout up printed", "Read", { file_path: "/history/logs/checkout-hooks/own-1a2b-root-setup-1790000000000.log" }, "allowed"],
    ["what setting another's up printed", "Read", { file_path: "/history/logs/checkout-hooks/other-9z-root-setup-1790000000000.log" }, "refused"],
    ["a search of everything kept", "Grep", { pattern: "x", path: RAW }, "refused"],
    ["the daemon's log", "Read", { file_path: "/history/logs/daemon.log" }, "refused"],
    ["a file in its run folder", "Read", { file_path: `${HANDED}/intentic-run-x/out` }, "allowed"],
    ["a search of its run folder", "Grep", { pattern: "x", path: HANDED }, "allowed"],
    ["another turn's run folder", "Read", { file_path: "/history/overlays/other-9z/sandbox-0f/tmp/out" }, "refused"],
    // What Claude Code keeps of its sessions, under the home folder.
    ["another session's transcript", "Read", { file_path: `${CLAUDE}/projects/-work/${OTHER}.jsonl` }, "refused"],
    ["a search of every session", "Grep", { pattern: "x", path: `${CLAUDE}/projects` }, "refused"],
    ["a search of the home folder", "Grep", { pattern: "x", path: homedir() }, "refused"],
    ["another session's helper", "Read", { file_path: `${CLAUDE}/projects/-work/${OTHER}/subagents/agent-a1.jsonl` }, "refused"],
    ["a result this session saved", "Read", { file_path: `${CLAUDE}/projects/-work/${SESSION}/tool-results/toolu_1.txt` }, "allowed"],
    ["a search of the results this session saved", "Grep", { pattern: "x", path: `${CLAUDE}/projects/-work/${SESSION}/tool-results` }, "allowed"],
    // A trimmed session goes on under a new id, and its notes still name the files saved under the old one.
    [
        "a result named in full, saved before the session was trimmed",
        "Read",
        { file_path: `${CLAUDE}/projects/-work/${OTHER}/tool-results/toolu_1.txt` },
        "allowed",
    ],
    ["a search of another session's results", "Glob", { pattern: `${CLAUDE}/projects/-work/${OTHER}/tool-results/*` }, "refused"],
    ["a file as another session found it", "Read", { file_path: `${CLAUDE}/file-history/${OTHER}/1f2e@v1` }, "refused"],
    ["the plan being written", "Write", { file_path: `${CLAUDE}/plans/quiet-otter.md` }, "allowed"],
    ["a listing of the plans", "Glob", { pattern: `${CLAUDE}/plans/*.md` }, "refused"],
    ["a skill in the home folder", "Read", { file_path: `${CLAUDE}/skills/intentic/SKILL.md` }, "allowed"],
    ["the home folder's own settings", "Read", { file_path: `${CLAUDE}/settings.json` }, "allowed"],
    [
        "what another session's background work printed",
        "Read",
        { file_path: `/tmp/claude-${process.getuid?.()}/-work/${OTHER}/tasks/b1.output` },
        "refused",
    ],
    ["what this session's printed", "Read", { file_path: `/tmp/claude-${process.getuid?.()}/-work/${SESSION}/tasks/b1.output` }, "allowed"],
    ["a search of every temporary file", "Grep", { pattern: "x", path: "/tmp" }, "refused"],
    ["a temporary file", "Read", { file_path: "/tmp/scratch.txt" }, "allowed"],
    // What the other runtimes keep: OpenCode's snapshots of the tree are beside the sign-ins.
    ["another runtime's snapshots of the tree", "Read", { file_path: "/agent-auth/opencode/snapshot/1f/objects/ab/cd" }, "refused"],
    ["a sign-in", "Read", { file_path: "/agent-auth/claude/credentials.json" }, "refused"],
    ["an output OpenCode saved, by the name it gave", "Read", { file_path: "/agent-auth/opencode/tool-output/tool_1a2b" }, "allowed"],
    ["a search of all it saved", "Grep", { pattern: "x", path: "/agent-auth/opencode/tool-output" }, "refused"],
    ["an output Cursor saved, by the name it gave", "Read", { file_path: `${homedir()}/.cursor/projects/work/agent-tools/${UUID}.txt` }, "allowed"],
    ["a transcript Cursor keeps", "Read", { file_path: `${homedir()}/.cursor/projects/work/agent-transcripts/1.jsonl` }, "refused"],
])("outside the workspace: %s", async (_what, tool, input, judged) => {
    const answer = await attempt(roleScopeHooks(scopeFor(WEB, undefined, PLACE)!), tool, input);
    expect(answer).toEqual(judged === "allowed" ? undefined : expect.stringContaining("This role works inside apps/web"));
    // A role with no folders reads there as it did.
    expect(await attempt(roleScopeHooks(scopeFor(NO_SANDBOX, undefined, PLACE)!), tool, input)).toBeUndefined();
});

test("with the folders the daemon keeps things in left unsaid, the history volume is where it is by default", async () => {
    const hooks = roleScopeHooks(scopeFor(WEB)!);
    expect(await attempt(hooks, "Read", { file_path: "/history/worktrees/other-9z/apps/api/a.ts" })).toContain("apps/web");
});
