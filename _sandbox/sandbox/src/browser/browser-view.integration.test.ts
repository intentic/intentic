import { once } from "node:events";
import { createAdaptorServer, type WebSocketServerLike } from "@hono/node-server";
import { pollUntil } from "@intentic/base/async";
import { unstubbed } from "@intentic/testing";
import { Hono } from "hono";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import type { Services } from "../composition.js";
import { closeBrowserSession, openBrowserSession } from "./sessions/browser-sessions.js";
import * as liveViewOriginal from "./cast/live-view.js";

/* The browser view's socket closing while its picture is still starting, over the real route: what the view set going by
   then (castd, its watch on the window) must end with it, though the socket's close found no view to stop yet. The browser
   and the picture are stand-ins, the picture's start held until the test lets it go. */

let starting = 0;
let showing = 0;
let start: () => void = () => undefined;
jest.doMock("./cast/live-view.js", () => ({
    ...liveViewOriginal,
    startLiveView: async () => {
        starting += 1;
        await new Promise<void>((resolve) => {
            start = resolve;
        });
        showing += 1;
        return unstubbed<liveViewOriginal.LiveView>("view", {
            stop: async () => {
                showing -= 1;
            },
        });
    },
}));

const { createBrowserViewRoute } = await import("./cast/browser-view.js");

// A window with one page and no DevTools session of its own for the daemon's watch (browser-sessions.ts).
const aBrowser = (): Browser => {
    const page: Page = unstubbed<Page>("page", { url: () => "about:blank", title: async () => "", on: () => page, once: () => page });
    const context: BrowserContext = unstubbed<BrowserContext>("context", {
        pages: () => [page],
        on: () => context,
        off: () => context,
        newCDPSession: async () => {
            throw new Error("no session for the daemon's own watch");
        },
    });
    const browser: Browser = unstubbed<Browser>("browser", { contexts: () => [context], on: () => browser, close: async () => undefined });
    return browser;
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
    test("is stopped as soon as it has started", async () => {
        const attach = jest.spyOn(chromium, "connectOverCDP").mockResolvedValue(aBrowser());
        const name = openBrowserSession({ sessionId: "1a7e0000-1111", server: "late-view", port: 43_301 }) ?? "";
        const server = await stand();
        try {
            const socket = new WebSocket(`${server.url}?session=${name}&media=1`);
            await once(socket, "open");
            expect(await until(() => starting === 1)).toBe(true);
            socket.close();
            expect(await until(() => server.sockets.clients.size === 0)).toBe(true);
            start();
            await new Promise((resolve) => setImmediate(resolve));
            expect(showing).toBe(0);
        } finally {
            await closeBrowserSession(name);
            attach.mockRestore();
            server.close();
        }
    });
});
