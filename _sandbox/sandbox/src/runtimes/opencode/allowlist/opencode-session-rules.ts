import type { PermissionRule } from "@opencode/client";
import { SERVER_PERMISSIONS } from "../opencode-config.js";
import { type OpenCodeMounts, sessionToolRules } from "../opencode-mcp.js";
import { DEFAULT_MODE_ASKS, type SessionJudge } from "../opencode-permissions.js";
import { allowedActions, allowlistRules, roleRules } from "./opencode-allowlist.js";
import type { HarnessProfile } from "@intentic/sandbox-contract/models/harness/harness-profile";
import { CORE_BUILTINS, profileSettings } from "../../../agent/run/decide/harness-profile.js";

// Every tool denied, OpenCode's own included: the wildcard keeps this from tracking OpenCode's tool names in step.
const NO_TOOLS: readonly PermissionRule[] = [{ action: "*", resource: "*", effect: "deny" }];

// What of a turn its session's rules read.
interface SessionRulesTurn {
    readonly sealed?: true;
    // A turn in `default` mode, whose edits and fetches a person approves.
    readonly approves?: boolean;
    readonly allowedTools?: readonly string[];
    // A turn on a core-tools profile (lean) is offered the core list below rather than everything OpenCode has.
    readonly harnessProfile?: HarnessProfile;
    readonly agent?: string;
    readonly role?: SessionJudge["role"];
}

// A core-tools turn's list (decide/harness-profile.ts CORE_BUILTINS): the shell and the files, its skills and the
// question, and every server mounted for it, which planning already cut to the profile's. Otherwise OpenCode 2.4 offers
// its own scheduler, image and video generation, model list, MCP resources, session and worktree tools beside them: on a
// lean endpoint turn 15 more tools, about 3,400 tokens of a 32k window (measured 2026-12-05, docs/ops/provider-conformance.md).
const coreToolsOf = (mounts: OpenCodeMounts): readonly string[] => [
    ...CORE_BUILTINS,
    "Skill",
    "AskUserQuestion",
    ...mounts.tools.map((tool) => `mcp__${tool.name}`),
];

/**
 * The rules a turn's session runs with: none for a sealed request; a turn's tool list, or a core-tools turn's own,
 * which denies everything else (opencode-allowlist.ts); else its mounted servers' (opencode-mcp.ts). In `default` mode,
 * the asks that put edits and fetches on a per-tool card. Last, what the role withholds (roleRules), which no rule before it may hand back.
 */
export const sessionRulesOf = (turn: SessionRulesTurn, mounts: OpenCodeMounts): PermissionRule[] => {
    if (turn.sealed === true) {
        return [...NO_TOOLS];
    }
    const asks = turn.approves === true ? DEFAULT_MODE_ASKS : [];
    const list = turn.allowedTools ?? (profileSettings(turn.harnessProfile).tools === "core" ? coreToolsOf(mounts) : undefined);
    const own =
        list === undefined
            ? [...sessionToolRules(mounts), ...asks]
            : allowlistRules(list, mounts, { plan: turn.agent === "plan", asks, serverAsks: SERVER_PERMISSIONS });
    return [...own, ...roleRules(turn.role, list === undefined ? undefined : allowedActions(list, mounts))];
};
