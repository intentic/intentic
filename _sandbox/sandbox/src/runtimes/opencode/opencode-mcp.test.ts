import type { AgentTool } from "../../agent/tools/agent-tools.js";
import { mcpServersOf, mcpToolNameOf, mountedServer, openCodeMounts, sessionToolRules } from "./opencode-mcp.js";

// How a turn's MCP servers are named, configured and shown on the one OpenCode server every conversation shares.

const WEB: AgentTool = { name: "web", url: "http://127.0.0.1:7000/mcp/web", token: "turn-bearer", timeoutMs: 120_000 };
const CARD: AgentTool = { name: "acme.billing", url: "https://mcp.example.com/billing" };

test("a conversation's servers keep one name on every turn, another conversation's differ, and a turn with none gets its own", () => {
    const { prefix } = openCodeMounts("chat-1", [WEB]);

    expect(openCodeMounts("chat-1", []).prefix).toBe(prefix);
    expect(openCodeMounts("chat-2", [WEB]).prefix).not.toBe(prefix);
    expect(openCodeMounts(undefined, []).prefix).not.toBe(openCodeMounts(undefined, []).prefix);
});

test("each server is remote, carries the turn's bearer and its call bound, exposes its tools directly, and never starts an OAuth sign-in", () => {
    const mounts = openCodeMounts("chat-1", [WEB, CARD]);

    expect(mcpServersOf(mounts)).toEqual([
        {
            name: `${mounts.prefix}web`,
            config: {
                type: "remote",
                url: "http://127.0.0.1:7000/mcp/web",
                headers: { Authorization: "Bearer turn-bearer" },
                oauth: false,
                codemode: false,
                timeout: { execution: 120_000 },
            },
        },
        { name: `${mounts.prefix}acme.billing`, config: { type: "remote", url: "https://mcp.example.com/billing", oauth: false, codemode: false } },
    ]);
});

// OpenCode keeps the last rule a call matches, so the denying rule comes first and the conversation's own after it.
test("a session denies every mounted server and then allows its own conversation's, where it mounts any", () => {
    const deny = { action: "intentic_*", resource: "*", effect: "deny" as const };
    const mounts = openCodeMounts("chat-1", [WEB]);

    expect(sessionToolRules(mounts)).toEqual([deny, { action: `${mounts.prefix}*`, resource: "*", effect: "allow" }]);
    expect(sessionToolRules(openCodeMounts("chat-1", []))).toEqual([deny]);
});

test("a mounted tool reads as the MCP call it is, and anything else passes through", () => {
    const mounts = openCodeMounts("chat-1", [WEB, CARD, { name: "web-archive", url: "http://127.0.0.1:7000/mcp/web-archive" }]);
    const { prefix } = mounts;
    const nameOf = mcpToolNameOf(mounts);
    const elsewhere = `${openCodeMounts("chat-2", []).prefix}web_browser_navigate`;

    expect(nameOf(`${prefix}web_browser_navigate`)).toBe("mcp__web__browser_navigate");
    // OpenCode sanitizes the dot out of the key; the card still reads under the server's own name.
    expect(nameOf(`${prefix}acme_billing_list_invoices`)).toBe("mcp__acme.billing__list_invoices");
    // The longer server name wins over the shorter one it starts with.
    expect(nameOf(`${prefix}web-archive_fetch`)).toBe("mcp__web-archive__fetch");
    expect(nameOf("bash")).toBe("bash");
    expect(nameOf(elsewhere)).toBe(elsewhere);
});

test("a mounted server is its own conversation's alone, and no turn's that mounts nothing", () => {
    const mounts = openCodeMounts("chat-1", [CARD]);

    expect(mountedServer(mounts, `${mounts.prefix}acme.billing`)).toBe("acme.billing");
    expect(mountedServer(openCodeMounts("chat-2", [CARD]), `${mounts.prefix}acme.billing`)).toBeUndefined();
    expect(mountedServer(openCodeMounts("chat-1", []), `${mounts.prefix}acme.billing`)).toBeUndefined();
    expect(mountedServer(mounts, "acme.billing")).toBeUndefined();
});
