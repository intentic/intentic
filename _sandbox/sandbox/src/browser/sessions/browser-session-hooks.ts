import type { HookCallbackMatcher, HookEvent } from "@anthropic-ai/claude-agent-sdk";
import { browserServerOfTool, holdBrowserSession, openBrowserSession } from "./browser-sessions.js";
import { ANONYMOUS_BROWSER_SERVER, ROUTED_BROWSER_SERVER } from "../tools/browser-tools.js";
import { drivesApp } from "../tools/apps/app-attach.js";
import { z } from "zod";

const BrowserCallSchema = z.object({ account: z.string().optional() });

const holdBrowserCall = (held: Map<string, () => void>, key: string, name: string, signal: AbortSignal): void => {
    const release = holdBrowserSession(name);
    const cleanup = (): void => {
        signal.removeEventListener("abort", cleanup);
        release();
        held.delete(key);
    };
    held.set(key, cleanup);
    if (signal.aborted) {
        cleanup();
    } else {
        signal.addEventListener("abort", cleanup, { once: true });
    }
};

/** The profile a browser tool call drives: its `account`'s owner, or the credential-free browser's for a call naming
 * none (or naming it) where the turn has it (`ports` holds its port). Undefined for a call on another server, one naming an
 * account this turn does not hold, and one that attaches or drives an app (apps/app-attach.ts), which has no window of
 * the sandbox's own to show. */
export const browserOwnerOfCall = (
    call: { readonly server: string | undefined; readonly tool: string; readonly account: string | undefined },
    turn: { readonly ports: Readonly<Record<string, number>>; readonly accounts: Readonly<Record<string, string>>; readonly conversationId?: string | undefined },
): string | undefined => {
    if (call.server !== ROUTED_BROWSER_SERVER) {
        return undefined;
    }
    const anonymous = turn.ports[ANONYMOUS_BROWSER_SERVER] !== undefined;
    const owner = call.account === undefined || call.account === ANONYMOUS_BROWSER_SERVER ? (anonymous ? ANONYMOUS_BROWSER_SERVER : undefined) : turn.accounts[call.account];
    return owner === ANONYMOUS_BROWSER_SERVER && drivesApp(turn.conversationId, call.tool) ? undefined : owner;
};

// Hooks that register or refresh a browser session: PreToolUse fires before Chromium launches, so the session appears
// at the start of navigation; PostToolUse stamps activity so a long turn keeps reading as active.
// ports/passkeys are the per-turn owner-to-port and owner-to-passkey-store maps from browser-tools.ts; accounts is the
// router's account-to-owner map, needed since the tool name alone doesn't say whose browser.
export const browserSessionHooks = (
    ports: Record<string, number>,
    passkeys: Record<string, string> = {},
    accounts: Record<string, string> = {},
    // Conversation this turn belongs to; carried on every record so the reaper can close by owner.
    owner?: string,
) => {
    const matcher = "mcp__.+__browser_.+";
    const touch = (server: string | undefined, sessionId: string): string | undefined => {
        const port = server === undefined ? undefined : ports[server];
        if (server === undefined || port === undefined) {
            return;
        }
        return openBrowserSession({ managed: true, sessionId, server, port, passkeyStore: passkeys[server], owner });
    };
    const held = new Map<string, () => void>();
    const hooks: HookCallbackMatcher = {
        matcher,
        hooks: [async (input, _toolUseId, { signal }) => {
            if (input.hook_event_name === "PreToolUse" || input.hook_event_name === "PostToolUse" || input.hook_event_name === "PostToolUseFailure") {
                const parsed = BrowserCallSchema.safeParse(input.tool_input);
                const call = { server: browserServerOfTool(input.tool_name), tool: input.tool_name, account: parsed.success ? parsed.data.account : undefined };
                const name = touch(browserOwnerOfCall(call, { ports, accounts, conversationId: owner }), input.session_id);
                const key = input.tool_use_id;
                held.get(key)?.();
                held.delete(key);
                if (input.hook_event_name === "PreToolUse" && name !== undefined) {
                    holdBrowserCall(held, key, name, signal);
                }
            }
            return {};
        }],
    };
    return { PreToolUse: [hooks], PostToolUse: [hooks], PostToolUseFailure: [hooks] } satisfies Partial<Record<HookEvent, HookCallbackMatcher[]>>;
};
