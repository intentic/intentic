import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browserSessionName } from "@intentic/sandbox-contract/session-names";
import {
    browserServerOfTool,
    closeBrowserSession,
    browserSessionContext,
    browserSessionPage,
    listBrowserSessions,
} from "./browser-sessions.js";
import { browserServersOf, prepareBrowserOwner } from "../tools/browser-tools.js";
import { browserSessionHooks } from "./browser-session-hooks.js";

test("a browser tool's server and session name are derived the same way everywhere", () => {
    expect(browserServerOfTool("mcp__web__browser_navigate")).toBe("web");
    expect(browserServerOfTool("mcp__reddit-main__browser_click")).toBe("reddit-main");
    expect(browserServerOfTool("mcp__hashline__hashline_edit")).toBeUndefined();
    expect(browserServerOfTool("Bash")).toBeUndefined();

    // Eight chars of the id, the same slice agentSessionName takes.
    expect(browserSessionName("abcd1234-5678-90ab-cdef-1234567890ab")).toBe("browser-abcd1234");
    expect(browserSessionName("!!!")).toBeUndefined();
});

// Exercises the real seam: an actual MCP server, real Chromium, real CDP attach, no mocks.
// Skips when the image has no Chromium installed.
const SESSION_ID = "e2e11111-2222";
const SESSION = "browser-e2e11111";

// Polls for a real event instead of sleeping a guess; capped so a real regression still fails on the assertion instead
// of hanging to the timeout.
const settle = async (until: () => boolean): Promise<void> => {
    for (let attempt = 0; attempt < 200 && !until(); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
};

const sessionNow = () => listBrowserSessions().find((session) => session.name === SESSION);

test(
    "the agent's browser is listed, watchable, and closable while the MCP drives it",
    async () => {
        const root = mkdtempSync(join(tmpdir(), "browser-sessions-"));
        // The turn reserves the port; the call that names the browser is what builds it. Driven here without the router
        // in between, since what is under test is the session the browser becomes, not how a call reaches it.
        const { ports } = await browserServersOf([], root, {
            routers: () => ({ handle: async () => undefined, close: () => undefined, live: () => [] }),
            lease: { open: ({ name }) => ({ name, url: `http://127.0.0.1:1/mcp/${name}`, token: "t" }) },
        });
        const port = ports["web"];
        if (port === undefined) {
            return; // no Chromium on disk — nothing to drive
        }
        const prepared = await prepareBrowserOwner([], root, "web", port);
        if ("refusal" in prepared) {
            throw new Error(`the credential-free browser would not start: ${prepared.refusal}`);
        }
        const web = prepared;

        const site = createServer((_request, response) => response.end("<title>Probe Page</title><h1>hello</h1>"));
        await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", () => resolve()));
        const url = `http://127.0.0.1:${(site.address() as { port: number }).port}/`;

        const child = spawn(web.command, web.args, { env: web.env, stdio: ["pipe", "pipe", "pipe"] });
        // Newline-delimited JSON-RPC over stdio, correlated by id.
        let buffered = "";
        const pending = new Map<number, (message: unknown) => void>();
        child.stdout.on("data", (chunk: Buffer) => {
            buffered += chunk.toString();
            let end: number;
            while ((end = buffered.indexOf("\n")) >= 0) {
                const line = buffered.slice(0, end);
                buffered = buffered.slice(end + 1);
                if (line.trim() === "") {
                    continue;
                }
                const message = JSON.parse(line) as { id?: number };
                if (message.id !== undefined) {
                    pending.get(message.id)?.(message);
                    pending.delete(message.id);
                }
            }
        });
        let nextId = 1;
        const call = (method: string, params: unknown): Promise<{ result?: { isError?: boolean } }> =>
            new Promise((resolve) => {
                const id = nextId++;
                pending.set(id, resolve as (message: unknown) => void);
                child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
            });

        try {
            await call("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1" } });
            child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);

            // PreToolUse fires with the tool name and session id before the tool runs.
            // One `browser` server since the merge (2026-12-19): a call naming no account drives the credential-free `web` browser.
            const hook = browserSessionHooks(ports).PreToolUse?.[0]?.hooks[0];
            const input = { hook_event_name: "PreToolUse", tool_name: "mcp__browser__browser_navigate", session_id: SESSION_ID, tool_input: { url } };
            await hook?.(input as never, "t1", { signal: new AbortController().signal });

            // Session exists from the hook alone, before Chromium paints anything.
            expect(listBrowserSessions().map((session) => session.name)).toContain(SESSION);

            const navigate = await call("tools/call", { name: "browser_navigate", arguments: { url } });
            expect(navigate.result?.isError ?? false).toBe(false);

            // Daemon's own attach sees the page the MCP created.
            const context = await browserSessionContext(SESSION);
            expect(context).toEqual(expect.any(Object));

            // Chromium reports a page's title a moment after the page itself; until then the label is its host.
            await settle(() => sessionNow()?.label === "Probe Page");
            const listed = sessionNow();
            expect(listed?.running).toBe(true);
            expect(listed?.label).toBe("Probe Page");
            expect(listed?.server).toBe("web");

            expect(listed?.pages).toHaveLength(1);
            const first = listed?.pages[0];
            expect(first?.url).toBe(url);
            expect(first?.title).toBe("Probe Page");
            expect(first?.active).toBe(true);

            // New tab becomes active; ids stay distinct across a relist even for the same url.
            const opened = await call("tools/call", { name: "browser_tabs", arguments: { action: "new" } });
            expect(opened.result?.isError ?? false).toBe(false);
            await settle(() => (sessionNow()?.pages.length ?? 0) >= 2);
            const twoTabs = sessionNow();
            expect(twoTabs?.pages.length).toBeGreaterThanOrEqual(2);
            expect(new Set(twoTabs?.pages.map((page) => page.id)).size).toBe(twoTabs!.pages.length);
            expect(twoTabs?.pages.filter((page) => page.active)).toHaveLength(1);

            // list to bind round trip (id to Page) is the tab strip's whole contract.
            for (const page of twoTabs?.pages ?? []) {
                expect(browserSessionPage(SESSION, page.id)).toEqual(expect.any(Object));
            }
            expect(browserSessionPage(SESSION, "p-nope")).toBeUndefined();

            const back = await call("tools/call", { name: "browser_navigate", arguments: { url } });
            expect(back.result?.isError ?? false).toBe(false);

            await settle(() => sessionNow()?.label === "Probe Page");

            // Closing ends the session but keeps its row, including where the agent went, listable afterward.
            await closeBrowserSession(SESSION);
            const dead = sessionNow();
            expect(dead?.running).toBe(false);
            expect(dead?.pages.length).toBeGreaterThanOrEqual(2);
            expect(dead?.finishedAt).toBeGreaterThan(0);
            // A finished session's label is the last page it drove, not the active slot every closing page walks back.
            expect(dead?.label).toBe("Probe Page");
            expect(dead?.pages.filter((page) => page.active)).toHaveLength(1);
            // Nothing to bind once the Chromium is gone; the handles it still lists are dead.
            expect(browserSessionPage(SESSION, dead?.pages[0]?.id ?? "")).toBeUndefined();
        } finally {
            child.kill();
            site.close();
        }
    },
    { timeout: 120_000 },
);
