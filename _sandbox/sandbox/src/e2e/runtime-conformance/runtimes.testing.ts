import {
    ACP,
    type AgentCapabilities,
    CLAUDE_CODE,
    CODEX,
    CURSOR,
    DEVIN,
    GROK_BUILD,
    KIMI_CLI,
    MUSE,
    OPENCODE,
    OPENCODE_GEMINI,
    PI,
} from "@intentic/sandbox-contract/models/agent-runtimes";
import { claudeCodeDriver } from "./drivers/claude-code.testing.js";
import { codexDriver } from "./drivers/codex.testing.js";
import { openCodeDriver } from "./drivers/opencode.testing.js";
import type { RuntimeRow } from "./kit.testing.js";

// THE RUNTIME TABLE: one row per runtime the daemon can serve a turn on, keyed by AgentCapabilities.runtime, so a new
// runtime does not compile until it has a row. A row is the runtime's own record, how the suite drives it (or why it
// cannot), and the claims it is known to break, each pinned as an expected failure with what is wrong.

export type RuntimeTable = { readonly [R in AgentCapabilities["runtime"]]: RuntimeRow };

export const RUNTIMES = {
    "claude-code": { capabilities: CLAUDE_CODE, driver: claudeCodeDriver() },
    codex: { capabilities: CODEX, driver: codexDriver() },
    "opencode-gemini": {
        capabilities: OPENCODE_GEMINI,
        driver: openCodeDriver(),
        mismatches: {
            // Found 2026-12-04: a skill written before the server's first turn is offered, one written after it is not.
            skillDiscovery: "the shared server reads its skill roots once, at its first turn: a skill added later is not offered until it restarts",
        },
    },
    opencode: {
        capabilities: OPENCODE,
        driver: { undriven: "the same loop and record as opencode-gemini, on xAI's provider block, whose sign-in is xAI's own OAuth: driven as opencode-gemini" },
    },
    acp: { capabilities: ACP, driver: { undriven: "a protocol floor, not one agent: every ACP agent is its own CLI on its own vendor's login" } },
    devin: { capabilities: DEVIN, driver: { undriven: "Devin's CLI reaches its model through Devin's cloud, which no base URL the daemon sets can redirect" } },
    "kimi-cli": { capabilities: KIMI_CLI, driver: { undriven: "Kimi Code signs in to Moonshot's cloud and names its own endpoint" } },
    "grok-build": { capabilities: GROK_BUILD, driver: { undriven: "Grok Build reaches its model through xAI's cloud on its own sign-in" } },
    pi: { capabilities: PI, driver: { undriven: "no driver yet: Pi calls its provider from its own login, and no provider pack installs it for this tier" } },
    cursor: { capabilities: CURSOR, driver: { undriven: "Cursor's SDK runs the model in Cursor's cloud, which no base URL redirects to a scripted model" } },
    muse: { capabilities: MUSE, driver: { undriven: "no driver yet: Muse Code's host is installed on demand by its Connect, not by a provider pack this tier installs" } },
} as const satisfies RuntimeTable;
