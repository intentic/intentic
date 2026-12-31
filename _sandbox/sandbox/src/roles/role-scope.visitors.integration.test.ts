import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import type { ToolCeiling } from "@intentic/sandbox-contract/schemas/tool-ceiling";
import { roleScopeHooks, roleScopeOf } from "./role-scope.js";
import { capRole, turnRole } from "./roles.js";

// What a turn a website's visitor drives may read, on a real disk. 2026-12-31: the Visitor chat's role names no folder, so
// its Read opened whatever path a visitor talked it into naming.

const SESSION = "0a1b2c3d-1111-4222-8333-444455556666";
const CLAUDE = `${homedir()}/.claude`;
const READ_ONLY: ToolCeiling = { files: "read", shell: false, sandbox: false };

let root: string;
beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "visitors-")));
    await mkdir(join(root, "shop/docs"), { recursive: true });
    await mkdir(join(root, ".intentic/config"), { recursive: true });
    await writeFile(join(root, "README.md"), "hello");
    await symlink(join(root, ".intentic/config"), join(root, "shop/linked"));
});
afterAll(() => rm(root, { recursive: true, force: true }));

// The refusal of one call by a visitor's turn, asked as the Claude CLI asks its hook; undefined when it is let through.
const refusalOf = async (tool_name: string, tool_input: Record<string, unknown>, ceiling: ToolCeiling = READ_ONLY, folders?: string[]): Promise<string | undefined> => {
    const role = capRole(turnRole({ roles: [{ id: "visitor-chat", capabilities: [] }], actsAs: "visitor-chat", unattended: true, roleFence: folders }), ceiling);
    const scope = roleScopeOf(role, root, { copies: { history: "/history", auth: "/agent-auth", conversationId: "own-1a2b", handed: [] }, visitors: true });
    // SAFETY: the hook reads the event's name, the tool, its input, its cwd and its session, all of them here.
    const event = { hook_event_name: "PreToolUse", tool_name, tool_input, cwd: root, session_id: SESSION } as unknown as HookInput;
    const answer = await roleScopeHooks(scope!).PreToolUse?.[0]?.hooks[0]?.(event, undefined, { signal: new AbortController().signal });
    // SAFETY: a PreToolUse hook answers with this shape or with nothing.
    return (answer as { hookSpecificOutput?: { permissionDecisionReason?: string } } | undefined)?.hookSpecificOutput?.permissionDecisionReason;
};

test.each<[what: string, tool: string, path: string, refusal: string | undefined]>([
    ["a page of the shop's docs", "Read", "shop/docs/shipping.md", undefined],
    ["a file at the workspace's root", "Read", "README.md", undefined],
    ["a search of one folder", "Grep", "shop", undefined],
    ["the sandbox's settings", "Read", ".intentic/config/automations.json", "no hidden file"],
    ["another visitor's chat", "Read", ".intentic/records/webchat-outbox.json", "no hidden file"],
    ["the settings through a link", "Read", "shop/linked/automations.json", "no hidden file"],
    ["a repository's git", "Read", "shop/.git/config", "no hidden file"],
    ["an env file", "Read", "shop/.env.local", "no hidden file"],
    ["a search of the sandbox's folder", "Grep", ".intentic", "no hidden file"],
    ["a search of the whole workspace, told where to look", "Grep", "", "Search one of its folders by path"],
    ["a file of the machine", "Read", "/etc/passwd", "nothing outside the workspace"],
    ["the environment of its own process", "Read", "/proc/self/environ", "nothing outside the workspace"],
    ["the home folder's settings", "Read", `${CLAUDE}/settings.json`, "nothing outside the workspace"],
    ["another conversation's transcript", "Read", "/history/conversations/other-9z/transcript.jsonl", "README.md, shop"],
    ["a result its own session saved", "Read", `${CLAUDE}/projects/-work/${SESSION}/tool-results/toolu_1.txt`, undefined],
])("%s", async (_what, tool, path, refusal) => {
    const answer = await refusalOf(tool, tool === "Grep" ? { pattern: "x", path: path === "" ? undefined : path } : { file_path: path });
    expect(answer).toEqual(refusal === undefined ? undefined : expect.stringContaining(refusal));
});

test("a role the owner kept to folders stays in them", async () => {
    const read = async (file_path: string) => refusalOf("Read", { file_path }, READ_ONLY, ["shop/docs"]);
    expect(await read("shop/docs/shipping.md")).toBeUndefined();
    expect(await read("README.md")).toContain("shop/docs");
    expect(await read("/etc/passwd")).toContain("nothing outside the workspace");
});

test("a role with the whole toolbox is held to it all the same", async () => {
    expect(await refusalOf("Read", { file_path: ".intentic/config/automations.json" }, {})).toContain("no hidden file");
});
