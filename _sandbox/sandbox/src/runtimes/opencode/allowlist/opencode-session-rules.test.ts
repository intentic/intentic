import { openCodeMounts } from "../opencode-mcp.js";
import { roleRules } from "./opencode-allowlist.js";
import { sessionRulesOf } from "./opencode-session-rules.js";

// What a role withholds, as OpenCode session rules that come after everything else, so nothing before them hands it back.

test("a withheld tool's action is denied last, and a fence puts every read and edit through the ask that checks its path", () => {
    expect(roleRules(undefined)).toEqual([]);
    expect(roleRules({ deniedTools: ["Edit", "Write", "Bash", "BashOutput", "Skill(x)"] })).toEqual([
        { action: "edit", resource: "*", effect: "deny" },
        { action: "shell", resource: "*", effect: "deny" },
        // A withheld skill by its name, as OpenCode's skill action is asked.
        { action: "skill", resource: "x", effect: "deny" },
    ]);
    expect(roleRules({ deniedTools: ["Edit"], scope: { cwd: "/w", fence: ["notes"], sandbox: true } })).toEqual([
        { action: "edit", resource: "*", effect: "deny" },
        { action: "read", resource: "*", effect: "ask" },
    ]);
});

test("the session's own rules come first and the role's last", () => {
    const rules = sessionRulesOf({ role: { deniedTools: ["WebFetch"] } }, openCodeMounts("chat-1", []));
    expect(rules.at(-1)).toEqual({ action: "webfetch", resource: "*", effect: "deny" });
    expect(sessionRulesOf({ sealed: true, role: { deniedTools: ["WebFetch"] } }, openCodeMounts("chat-1", []))).toEqual([{ action: "*", resource: "*", effect: "deny" }]);
});

// A lean turn on OpenCode opened on 27 tools, 15 of them OpenCode's own scheduler, image, session and worktree tools
// (2026-12-05): the core profile offers the shell, the files, skills, the question and the turn's own servers alone.
test("a core-tools turn's session denies everything but the core tools and its own servers", () => {
    const mounts = openCodeMounts("chat-1", [{ name: "ui", url: "http://127.0.0.1:7000/mcp/ui" }]);
    const rules = sessionRulesOf({ harnessProfile: "lean" }, mounts);
    const allowed = rules.filter((rule) => rule.effect === "allow").map((rule) => rule.action);

    expect(rules[0]).toEqual({ action: "*", resource: "*", effect: "deny" });
    expect(allowed).toEqual(expect.arrayContaining(["shell", "read", "edit", "glob", "grep", "skill", "question", `${mounts.prefix}ui_*`]));
    expect(allowed).not.toContain("subagent");
    expect(allowed).not.toContain("webfetch");
    // A tool list the turn was given still wins over the profile's, and the other profiles keep every tool.
    expect(sessionRulesOf({ harnessProfile: "lean", allowedTools: ["Read"] }, mounts).filter((rule) => rule.effect === "allow").map((rule) => rule.action)).toEqual([
        "read",
        "external_directory",
    ]);
    expect(sessionRulesOf({ harnessProfile: "standard" }, mounts)[0]).not.toEqual({ action: "*", resource: "*", effect: "deny" });
});
