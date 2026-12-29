import type { PermissionRule } from "@opencode/client";
import { SERVER_PERMISSIONS } from "../opencode-config.js";
import { mcpToolKey, openCodeMounts } from "../opencode-mcp.js";
import { DEFAULT_MODE_ASKS } from "../opencode-permissions.js";
import { allowedActions, allowlistRules, roleRules } from "./opencode-allowlist.js";
import { sessionRulesOf } from "./opencode-session-rules.js";

// A turn's tool list and role as the OpenCode session rules that hold them: what is offered, what is still asked about.

const mounts = openCodeMounts("chat-1", [
    { name: "web", url: "http://127.0.0.1:7000/mcp/web" },
    { name: "ui", url: "http://127.0.0.1:7000/mcp/ui" },
]);
const BUILD = { plan: false, asks: [], serverAsks: SERVER_PERMISSIONS };

const rule = (action: string, effect: PermissionRule["effect"], resource = "*"): PermissionRule => ({ action, resource, effect });
const DENY_ALL = rule("*", "deny");

test.each<[why: string, list: readonly string[], actions: readonly string[]]>([
    ["Claude's names become OpenCode's, one OpenCode lacks allows nothing", ["Read", "WebFetch", "Task", "NotebookEdit"], ["read", "webfetch", "subagent"]],
    // OpenCode's edit and write tools share one action: allowing it for Edit alone would let the model write whole files.
    ["Edit alone allows no edit", ["Edit"], []],
    ["nor does Write alone", ["Write"], []],
    ["both together do", ["Edit", "Write"], ["edit"]],
    ["a narrowed shell entry allows the shell, whose commands are checked as they are asked", ["Bash(git log:*)"], ["shell"]],
    ["any other narrowing allows nothing", ["Read(./src/**)", "WebFetch(domain:example.com)"], []],
    ["an MCP entry allows a server of this turn, whole", ["mcp__web__*"], [`${mounts.prefix}web_*`]],
    ["or one tool of it, never a server it did not mount", ["mcp__ui__ask", "mcp__elsewhere__run"], [mcpToolKey(mounts, "ui", "ask")]],
])("%s", (_why, list, actions) => {
    expect([...allowedActions(list, mounts)]).toEqual([...actions]);
});

// Server `a` tool `b_c` and server `a_b` tool `c` have the same key: no pattern can tell them apart, so neither is allowed.
test("two servers whose tool keys could match each other's are both left out", () => {
    const clash = openCodeMounts("chat-1", [
        { name: "a", url: "http://127.0.0.1:1/a" },
        { name: "a_b", url: "http://127.0.0.1:1/ab" },
    ]);

    expect([...allowedActions(["mcp__a", "mcp__a_b", "mcp__a_b__c"], clash)]).toEqual([]);
});

// Rules are read last first. An ask kept for an action off the list would offer its tool to the model again.
test("a listed turn denies everything, allows the list, then keeps the asks of the listed actions and a plan agent's own denial", () => {
    expect(allowlistRules(["Bash(npm test)", "Read"], mounts, BUILD)).toEqual([
        DENY_ALL,
        rule("shell", "allow"),
        rule("read", "allow"),
        rule("external_directory", "allow"),
        rule("shell", "ask"),
    ]);
    expect(allowlistRules(["WebSearch"], mounts, { ...BUILD, asks: DEFAULT_MODE_ASKS })).toEqual([DENY_ALL, rule("websearch", "allow")]);
    expect(allowlistRules(["Edit", "Write", "WebFetch"], mounts, { ...BUILD, plan: true, asks: DEFAULT_MODE_ASKS })).toEqual([
        DENY_ALL,
        rule("webfetch", "allow"),
        rule("edit", "allow"),
        rule("external_directory", "allow"),
        rule("edit", "ask"),
        rule("webfetch", "ask"),
        rule("edit", "deny"),
    ]);
});

test("a role's withheld tools are denied, and its folders put every file tool through the ask that checks the path", () => {
    expect(roleRules({ deniedTools: ["Edit", "Write", "Bash", "BashOutput", "Skill(x)"] })).toEqual([rule("edit", "deny"), rule("shell", "deny"), rule("skill", "deny", "x")]);
    expect(roleRules({ deniedTools: ["Edit"], scope: { cwd: "/w", fence: ["notes"], sandbox: true } })).toEqual([rule("edit", "deny"), rule("read", "ask"), rule("glob", "ask"), rule("grep", "ask")]);
    // No folders, only the sandbox's own config kept from it: a search changes nothing, so it is not asked about.
    expect(roleRules({ scope: { cwd: "/w", fence: undefined, sandbox: false } })).toEqual([rule("read", "ask"), rule("edit", "ask")]);
});

// An ask offers its tool to the model again, so a folder's asks may not name one the turn's list left out.
test("a role's folders ask about the listed file tools only", () => {
    const role = { scope: { cwd: "/w", fence: ["notes"], sandbox: true } };

    expect(sessionRulesOf({ allowedTools: ["Read"], role }, mounts)).toEqual([DENY_ALL, rule("read", "allow"), rule("external_directory", "allow"), rule("read", "ask")]);
});

test("the role's rules come last, so nothing before them hands a tool back, and a sealed turn is denied everything", () => {
    const role = { deniedTools: ["WebFetch"] };

    expect(sessionRulesOf({ allowedTools: ["WebFetch"], role }, mounts).at(-1)).toEqual(rule("webfetch", "deny"));
    expect(sessionRulesOf({ sealed: true, role }, mounts)).toEqual([DENY_ALL]);
});

// A lean turn on OpenCode opened on 27 tools, 15 of them OpenCode's own (2026-12-05).
test("a lean turn is offered the core tools and its own servers alone, unless it has a list of its own", () => {
    const rules = sessionRulesOf({ harnessProfile: "lean" }, mounts);
    const allowed = rules.filter((entry) => entry.effect === "allow").map((entry) => entry.action);

    expect(rules[0]).toEqual(DENY_ALL);
    expect(allowed).toEqual(expect.arrayContaining(["shell", "read", "edit", `${mounts.prefix}ui_*`]));
    expect(allowed).not.toContain("subagent");
    expect(sessionRulesOf({ harnessProfile: "lean", allowedTools: ["WebSearch"] }, mounts)).toEqual([DENY_ALL, rule("websearch", "allow")]);
});
