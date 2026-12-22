import { once } from "node:events";
import { createAdaptorServer, type WebSocketServerLike } from "@hono/node-server";
import { pollUntil } from "@intentic/base/async";
import { unstubbed } from "@intentic/testing";
import { Hono } from "hono";
import { type Browser, type BrowserContext, type CDPSession, chromium, type Page } from "playwright";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import type { Services } from "../composition.js";
import { closeBrowserSession, openBrowserSession } from "./sessions/browser-sessions.js";
import { createBrowserViewRoute } from "./cast/browser-view.js";

/* The browser view's socket closing while its picture is still starting, over the real route: what the view set going by
   then (a screencast, its timers, its listeners on the window) must end with it, though the socket's close found no view
   to stop yet. The browser is a stand-in whose DevTools session the test hands over when it chooses, and it has no
   display, so the view is the frames one. */

// A window with one page. The first DevTools session asked for is the daemon's own (browser-sessions.ts), refused as a
// page that has none; the next is the view's, given by `grant`.
const windowOf = () => {
    const sent: string[] = [];
    const listening = new Set<unknown>();
    let detached = 0;
    let asked = 0;
    let grant: () => void = () => undefined;
    const granted = new Promise<void>((resolve) => {
        grant = resolve;
    });
    const session: CDPSession = unstubbed<CDPSession>("session", {
        // SAFETY: the view reads nothing off what it sends here, so one empty answer serves every method.
        send: (async (method: string) => {
            sent.push(method);
            return {};
        }) as CDPSession["send"],
        on: () => session,
        detach: async () => {
            detached += 1;
        },
    });
    const page: Page = unstubbed<Page>("page", {
        url: () => "about:blank",
        title: async () => "",
        on: () => page,
        once: () => page,
        setViewportSize: async () => undefined,
    });
    const context: BrowserContext = unstubbed<BrowserContext>("context", {
        pages: () => [page],
        on: (_event: string, listener: unknown) => {
            listening.add(listener);
            return context;
        },
        off: (_event: string, listener: unknown) => {
            listening.delete(listener);
            return context;
        },
        newCDPSession: async () => {
            asked += 1;
            if (asked === 1) {
                throw new Error("no session for the daemon's own watch");
            }
            await granted;
            return session;
        },
    });
    const browser: Browser = unstubbed<Browser>("browser", { contexts: () => [context], on: () => browser, close: async () => undefined });
    return { browser, sent, listening, grant: () => grant(), asked: () => asked, detached: () => detached };
};

// The route on a loopback server; the daemon's own sockets are what tells the test the close reached it.
const stand = async () => {
    const services = unstubbed<Services>("services", {
        logger: unstubbed<Services["logger"]>("logger", { warn: () => undefined, debug: () => undefined }),
        auth: undefined,
    });
    const app = new Hono().get("/system/browser-view", createBrowserViewRoute(services));
    const sockets = new WebSocketServer({ noServer: true });
    // SAFETY: ws's own server is the one hono's adapter is written against; the types differ only in that ws spells
    // `options.noServer` as possibly undefined, which exactOptionalPropertyTypes reads as another type.
    const server = createAdaptorServer({ fetch: app.fetch, websocket: { server: sockets as WebSocketServerLike } });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = z.object({ port: z.number() }).parse(server.address());
    return { sockets, url: `ws://127.0.0.1:${port}/system/browser-view`, close: () => server.close() };
};

const until = (check: () => boolean): Promise<boolean> => pollUntil(check, { intervalMs: 5, timeoutMs: 3_000 });

describe("a browser view whose socket closes while its picture is starting", () => {
    test("is stopped as soon as it has started, with its session and its listeners on the window", async () => {
        const window = windowOf();
        const attach = jest.spyOn(chromium, "connectOverCDP").mockResolvedValue(window.browser);
        const name = openBrowserSession({ sessionId: "1a7e0000-1111", server: "late-view", port: 43_301 }) ?? "";
        const server = await stand();
        try {
            const socket = new WebSocket(`${server.url}?session=${name}`);
            await once(socket, "open");
            // The daemon's own ask, then the view's: it waits on Chromium now.
            expect(await until(() => window.asked() === 2)).toBe(true);
            const watching = window.listening.size;
            socket.close();
            expect(await until(() => server.sockets.clients.size === 0)).toBe(true);

            window.grant();
            expect(await until(() => window.detached() === 1)).toBe(true);
            // The daemon's own listener on the window's tabs stays; the view's is gone.
            expect(window.listening.size).toBe(watching - 1);
        } finally {
            await closeBrowserSession(name);
            attach.mockRestore();
            server.close();
        }
    });
});
