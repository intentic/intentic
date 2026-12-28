import { openBrowserSession } from "../../browser/sessions/browser-sessions.js";
import { z } from "zod";
import { browserOwnerOfCall } from "../../browser/sessions/browser-session-hooks.js";
import type { CodexItem } from "./codex-app-server.js";

export interface CodexBrowserContext {
    readonly ports: Readonly<Record<string, number>>;
    readonly passkeys: Readonly<Record<string, string>>;
    // The browser server's account→owner map, which a call's `account` argument is read against.
    readonly accounts: Readonly<Record<string, string>>;
    readonly owner?: string;
    // Present only on a resumed invocation; a new thread learns its id from thread.started first.
    readonly sessionId?: string;
}

const CallArgsSchema = z.looseObject({ account: z.string().optional() });

// Ties a browser call to the profile whose session drives it, so opened pages belong to that account: its `account`
// argument's, or the credential-free browser's for a call naming none (browser-session-hooks.ts browserOwnerOfCall).
export const attachBrowserSession = (
    item: Extract<CodexItem, { type: "mcp_tool_call" }>,
    threadId: string | undefined,
    browser: CodexBrowserContext | undefined,
): string | undefined => {
    if (browser === undefined || !item.tool.startsWith("browser_")) {
        return;
    }
    const account = CallArgsSchema.safeParse(item.arguments).data?.account;
    const profile = browserOwnerOfCall({ server: item.server, tool: item.tool, account }, { ports: browser.ports, accounts: browser.accounts, conversationId: browser.owner });
    const port = profile === undefined ? undefined : browser.ports[profile];
    const sessionId = threadId ?? browser.sessionId;
    if (profile === undefined || port === undefined || sessionId === undefined) {
        return;
    }
    return openBrowserSession({ managed: true, sessionId, server: profile, port, passkeyStore: browser.passkeys[profile], owner: browser.owner });
};
