import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { within } from "@intentic/base/async";
import { freePort } from "@intentic/base/fs";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { requires } from "@intentic/testing/requires";
import { displayOf, ensureDisplay, releaseDisplay } from "../../cast/display.js";
import { type BrowserRouter, createBrowserRouter } from "../../tools/browser-router.js";
import { browserToolSchemas, prepareBrowserOwner } from "../../tools/browser-tools.js";
import { browserSessionContext, browserSessionRunning, closeBrowserSession, openBrowserSession } from "../browser-sessions.js";
import { browserFingerprint } from "../fingerprint.js";
import { launchOwnerBrowser, type OwnerBrowser } from "../owner-browser.js";
import { takeProfile } from "./profile-takeover.js";
import { launchSessionDir } from "../session-store.js";

// The owner opening an account's window while an agent's browser is still on its profile, with the real
// @playwright/mcp and the real Chromium on both sides: an agent that found the site signed out asks its owner to sign
// in and leaves its browser open meanwhile, so this is the usual case for that window, not a rare one.

const playwright = await import("playwright").catch(() => undefined);
const machine = requires(playwright !== undefined && existsSync(playwright.chromium.executablePath()) && existsSync("/usr/bin/Xvfb"), "Xvfb and Playwright's Chromium", {
    absentOnCi: "no CI job that runs the daemon's suites installs the browser pack; the sandbox image carries it",
});

const ACCOUNT = `takeover-${process.pid}`;
const account: Capability = { id: ACCOUNT, kind: "browser", config: { platform: "website" } };

let server: Server;
let origin: string;
let root: string;
let port: number;
const cookiesSeen: (string | undefined)[] = [];
const routers: BrowserRouter[] = [];

// One conversation's browsers, as its turn mounts them.
const routerOf = (conversationId: string, reserved: number): BrowserRouter => {
    const router = createBrowserRouter(
        { accounts: { [ACCOUNT]: ACCOUNT }, owners: { [ACCOUNT]: { port: reserved } }, backendEnv: {}, conversationId },
        { toolSchemas: browserToolSchemas, prepare: (owner, at) => prepareBrowserOwner([account], root, owner, at, conversationId) },
    );
    routers.push(router);
    return router;
};

beforeAll(async () => {
    server = createServer((request, response) => {
        cookiesSeen.push(request.headers.cookie);
        response.setHeader("content-type", "text/html");
        response.setHeader("set-cookie", "agent=kept; Max-Age=3600; Path=/");
        response.end("<html><title>site</title><body>ok</body></html>");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    // SAFETY: a TCP server that is listening has an AddressInfo.
    origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    root = mkdtempSync(join(tmpdir(), "profile-takeover-"));
    port = await freePort();
});

afterAll(() => {
    routers.forEach((router) => router.close());
    server.close();
    releaseDisplay(ACCOUNT);
    rmSync(root, { recursive: true, force: true });
});

const callOn = async (router: BrowserRouter, name: string, args: Record<string, unknown> = {}): Promise<{ readonly text: string; readonly failed: boolean }> => {
    const answer = await router.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { account: ACCOUNT, ...args } } });
    // SAFETY: a tools/call answer the router relays or builds carries a tool result, or the JSON-RPC error beside it.
    const { result, error } = answer as { result?: { content: { text: string }[]; isError?: boolean }; error?: { message: string } };
    return { text: result?.content.map((block) => block.text).join("\n") ?? error?.message ?? "", failed: error !== undefined || result?.isError === true };
};

const openWindow = async (): Promise<OwnerBrowser> => {
    if (playwright === undefined) {
        throw new Error("unreachable: guarded by skipIf");
    }
    const display = await ensureDisplay(ACCOUNT);
    return launchOwnerBrowser(playwright, {
        executablePath: playwright.chromium.executablePath(),
        userDataDir: await launchSessionDir(root, ACCOUNT),
        display: display.name,
        fingerprint: await browserFingerprint(root, ACCOUNT),
        windowArgs: [],
    });
};

test.skipIf(!machine.runs)(machine.title("the owner's window takes the profile from an agent's open browser, and gives it back"), async () => {
    const router = routerOf("agent", port);
    const navigate = () => callOn(router, "browser_navigate", { url: origin });
    expect(await navigate()).toMatchObject({ failed: false });

    // Watched, as every agent's browser is: its session lets the display go when it notices the browser has.
    const session = openBrowserSession({ sessionId: "7a4e0e5e-0000-4000-8000-000000000001", server: ACCOUNT, port }) ?? "";
    expect((await browserSessionContext(session))?.pages().map((page) => page.url())).toEqual([`${origin}/`]);

    // The profile is the agent's: a window opened over it says so, rather than exiting with nothing to say.
    await expect(openWindow()).rejects.toThrow("another browser is still open on this profile");

    const taken = takeProfile(ACCOUNT);
    await taken?.free;
    const window = await openWindow();
    try {
        // Ended in order, not killed: what the agent's browser held was written to the profile first.
        const cookies = await window.context.cookies(origin);
        expect(cookies.find((cookie) => cookie.name === "agent")?.value).toBe("kept");
        // The agent's next call is told why, and starts nothing on the profile the owner is using.
        expect(await navigate()).toMatchObject({ failed: true, text: expect.stringContaining("open in a login window") });
        expect(window.context.pages()).toHaveLength(1);
        expect(browserSessionRunning(session)).toBe(false);
        // A refused call still opened a session for its agent, whose end lets go of the display the owner is looking at.
        const display = displayOf(ACCOUNT);
        await closeBrowserSession(openBrowserSession({ sessionId: "7a4e0e5f-0000-4000-8000-000000000002", server: ACCOUNT, port }) ?? "");
        expect(displayOf(ACCOUNT)).toEqual(display);
    } finally {
        await window.close();
        taken?.release();
    }

    expect(await navigate()).toMatchObject({ failed: false, text: expect.stringContaining("This is a new one") });
    router.close();
    // Four Chromium starts, two of them through @playwright/mcp: a couple of seconds idle, far longer on a busy machine.
}, 120_000);

test.skipIf(!machine.runs)(machine.title("one agent's account goes to another once the first closes its browser, signed in as it was left"), async () => {
    const parent = routerOf("parent", await freePort());
    const child = routerOf("child", await freePort());
    expect(await callOn(parent, "browser_navigate", { url: origin })).toMatchObject({ failed: false });

    // Waits rather than starting a second Chromium on the profile, which Playwright could only refuse.
    const asked = callOn(child, "browser_navigate", { url: origin });
    expect(await within(asked, 1_500, "still waiting")).toBe("still waiting");
    await callOn(parent, "browser_close");
    // As it closes, not when the wait gives up.
    expect(await within(asked, 20_000, "never woken")).toMatchObject({ failed: false });
    expect(cookiesSeen.at(-1)).toContain("agent=kept");
    expect(parent.live()).toEqual([]);

    // And back, as the other's turn ends.
    const again = callOn(parent, "browser_navigate", { url: origin });
    child.close();
    expect(await within(again, 20_000, "never woken")).toMatchObject({ failed: false, text: expect.stringContaining('conversation "child" needed the account') });
    // Three Chromium starts through @playwright/mcp: a few seconds idle, far longer on a busy machine.
}, 120_000);
