import { once } from "node:events";
import { createAdaptorServer, type WebSocketServerLike } from "@hono/node-server";
import { pollUntil } from "@intentic/base/async";
import { unstubbed } from "@intentic/testing";
import { Hono } from "hono";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import type { Services } from "../composition.js";
import * as desktopOriginal from "./agent-desktop.js";
import * as mediaOriginal from "./desktop-media.js";

/* The desktop view's socket closing while its picture is still starting, over the real route: nothing it would have kept
   for as long as it stays open may be left going after that, since the socket's close has already run and ends nothing
   more. The desktop and castd are stand-ins, the picture's start held until the test lets it go. */

let watching = 0;
let taken = 0;
jest.doMock("./agent-desktop.js", () => ({
    ...desktopOriginal,
    agentDesktop: async () => unstubbed<desktopOriginal.AgentDesktop>("desktop", { display: { name: ":132", width: 1280, height: 800 } }),
    ownerHoldOpen: () => {
        taken += 1;
        return () => undefined;
    },
    desktopWatched: () => {
        watching += 1;
        return () => {
            watching -= 1;
        };
    },
}));

let starting = 0;
let showing = 0;
let start: () => void = () => undefined;
jest.doMock("./desktop-media.js", () => ({
    ...mediaOriginal,
    startDesktopMedia: async () => {
        starting += 1;
        await new Promise<void>((resolve) => {
            start = resolve;
        });
        showing += 1;
        return unstubbed<mediaOriginal.DesktopMedia>("media", {
            stop: () => {
                showing -= 1;
            },
        });
    },
}));

const { createDesktopViewRoute } = await import("./desktop-view.js");

const until = (check: () => boolean): Promise<boolean> => pollUntil(check, { intervalMs: 5, timeoutMs: 3_000 });

const stand = async (over: Partial<Services> = {}) => {
    const services = unstubbed<Services>("services", { logger: unstubbed<Services["logger"]>("logger", { warn: () => undefined }), auth: undefined, ...over });
    const app = new Hono().get("/system/desktop-view", createDesktopViewRoute(services));
    const sockets = new WebSocketServer({ noServer: true });
    // SAFETY: ws's own server is the one hono's adapter is written against; the types differ only in that ws spells
    // `options.noServer` as possibly undefined, which exactOptionalPropertyTypes reads as another type.
    const server = createAdaptorServer({ fetch: app.fetch, websocket: { server: sockets as WebSocketServerLike } });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = z.object({ port: z.number() }).parse(server.address());
    const socket = new WebSocket(`ws://127.0.0.1:${port}/system/desktop-view?media=1`);
    await once(socket, "open");
    return { socket, ended: () => until(() => sockets.clients.size === 0), close: () => server.close() };
};

test("a desktop view left while its picture was starting leaves no picture and no watch on the desktop's windows going", async () => {
    const view = await stand();
    try {
        expect(await until(() => starting === 1)).toBe(true);
        view.socket.close();
        expect(await view.ended()).toBe(true);
        start();
        await new Promise((resolve) => setImmediate(resolve));
        expect([watching, showing]).toEqual([0, 0]);
    } finally {
        view.close();
    }
});

test("a visitor refused at the door cannot take the desktop from the agents before the socket is gone", async () => {
    const auth = unstubbed<NonNullable<Services["auth"]>>("auth", {});
    const view = await stand({ auth, wsTickets: unstubbed<Services["wsTickets"]>("wsTickets", { redeem: () => undefined }) });
    try {
        view.socket.send(JSON.stringify({ type: "control", driving: true }));
        expect(await view.ended()).toBe(true);
        expect(taken).toBe(0);
    } finally {
        view.close();
    }
});
