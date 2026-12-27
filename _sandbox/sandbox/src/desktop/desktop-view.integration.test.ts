import { execFile, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createAdaptorServer, type WebSocketServerLike } from "@hono/node-server";
import { pollUntil } from "@intentic/base/async";
import { unstubbed } from "@intentic/testing";
import { requires } from "@intentic/testing/requires";
import { Hono } from "hono";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import { releaseDisplay } from "../browser/cast/display.js";
import { ownDisplays } from "../browser/cast/own-displays.testing.js";
import { castdBinary, castdOf, configureCastd, stopCastd } from "../browser/media/castd.js";
import { ensureMediaKey } from "../browser/media/media-token.js";
import type { Services } from "../composition.js";
import { onRuntimeChange } from "../seams/runtime-feed.js";
import { agentDesktop, DESKTOP_KEY, desktopAvailable, desktopState, ownerHolds } from "./agent-desktop.js";
import { createDesktopViewRoute } from "./desktop-view.js";

/* One window of the sandbox's desktop over the real socket: a real Xvfb with openbox on it, an xmessage to show and
   castd serving it. What it pins is what no unit can: that castd's picture is the window's own inside, that it follows
   the window as it moves and resizes, that taking over raises the window, and that a closed window says `gone` and closes
   the socket. The owner's hands are castd's, on the media socket (its input tests, _sandbox/castd). */

const exec = promisify(execFile);

const x11 = requires(
    desktopAvailable() && castdBinary() !== undefined && ["/usr/bin/xmessage", "/usr/bin/wmctrl", "/usr/bin/xwininfo", "/usr/bin/xprop"].every((path) => existsSync(path)),
    "castd and the browser pack's Xvfb, ffmpeg and xdotool, with openbox, wmctrl, xwininfo, xprop and xmessage",
    { absentOnCi: "no CI job that runs the daemon's suites installs the browser pack or builds castd; the sandbox image carries both" },
);

// Generous but finite, so a regression fails rather than hangs.
const settle = (until: () => boolean | Promise<boolean>): Promise<boolean> => pollUntil(until, { intervalMs: 100, timeoutMs: 20_000 });

// What the view says, as far as these tests read it; anything else it says is kept but not looked at.
const SaidSchema = z.looseObject({ type: z.string(), path: z.string().optional() });

interface Wire {
    readonly json: z.infer<typeof SaidSchema>[];
    closed?: number;
}

// What the castd behind a window's view is cropped to: the picture its viewers see.
const cropOf = async (window: string) => {
    const crop = (await castdOf(`${DESKTOP_KEY}-window-${window}`)?.control.geometry())?.crop;
    return crop === undefined || crop === null ? undefined : { x: crop.x, y: crop.y, width: crop.w, height: crop.h };
};

const stand = async () => {
    // No auth: the loopback daemon, which takes no ticket.
    const services = unstubbed<Services>("services", { logger: unstubbed<Services["logger"]>("logger", { warn: () => undefined }), auth: undefined });
    const app = new Hono().get("/system/desktop-view", createDesktopViewRoute(services));
    // SAFETY: ws's own server is the one hono's adapter is written against; the types differ only in that ws spells
    // `options.noServer` as possibly undefined, which exactOptionalPropertyTypes reads as another type.
    const sockets = new WebSocketServer({ noServer: true }) as WebSocketServerLike;
    const server = createAdaptorServer({ fetch: app.fetch, websocket: { server: sockets } });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = z.object({ port: z.number() }).parse(server.address());
    const open = async (query: string): Promise<{ socket: WebSocket; wire: Wire }> => {
        const wire: Wire = { json: [] };
        const socket = new WebSocket(`ws://127.0.0.1:${port}/system/desktop-view?media=1&${query}`);
        socket.on("message", (data, binary) => {
            if (!binary) {
                wire.json.push(SaidSchema.parse(JSON.parse(String(data))));
            }
        });
        socket.on("close", (code) => {
            wire.closed = code;
        });
        await once(socket, "open");
        return { socket, wire };
    };
    return { open, close: () => server.close() };
};

// A cast directory of the test's own, never the sandbox's.
const dir = mkdtempSync(join(tmpdir(), "desktop-view-"));

ownDisplays();

beforeAll(() => configureCastd({ dir, mediaKey: () => ensureMediaKey(dir), startMs: 20_000, recordDir: join(dir, "recordings") }));

afterAll(() => {
    stopCastd(DESKTOP_KEY);
    releaseDisplay(DESKTOP_KEY);
    rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!x11.runs)(x11.title("one window of the sandbox's desktop, over the view's socket"), () => {
    test(
        "is the window's inside, followed as it moves and resizes, raised when taken over, and gone once it closes",
        async () => {
            const desk = await agentDesktop();
            const env = { ...process.env, DISPLAY: desk.display.name };
            const title = `desktop-view-${process.pid}`;
            const program = spawn("xmessage", ["-title", title, "-geometry", "300x120+100+150", "a window to show alone"], { env, stdio: "ignore" });
            let over: ReturnType<typeof spawn> | undefined;
            const server = await stand();
            try {
                // The list the editor reads names it, with the id the view takes.
                let id: string | undefined;
                await settle(async () => {
                    id = (await desktopState()).list?.find((window) => window.title === title)?.id;
                    return id !== undefined;
                });
                if (id === undefined) {
                    throw new Error(`the desktop never listed ${title}`);
                }
                const window = id;
                expect((await desktopState()).list?.find((entry) => entry.id === window)).toMatchObject({ app: "Xmessage", title });
                const place = async () => {
                    const { stdout } = await exec("xwininfo", ["-id", window], { env });
                    const field = (name: string) => Number(new RegExp(`${name}:\\s*(-?\\d+)`).exec(stdout)?.[1]);
                    return { x: field("Absolute upper-left X"), y: field("Absolute upper-left Y"), width: field("Width"), height: field("Height") };
                };

                over = spawn("xmessage", ["-title", `${title}-over`, "-geometry", "200x80+600+150", "another window"], { env, stdio: "ignore" });
                const { socket, wire } = await server.open(`window=${window}`);
                await settle(() => wire.json.some((message) => message.type === "media"));
                expect(wire.json.find((message) => message.type === "media")?.path).toContain("/system/browser-media/cast-desktop-window-");
                // The window's inside where it is, even both ways for the encoder.
                const shown = async () => {
                    const at = await place();
                    return { ...at, width: at.width - (at.width % 2), height: at.height - (at.height % 2) };
                };
                const follows = async (): Promise<boolean> => JSON.stringify(await cropOf(window)) === JSON.stringify(await shown());
                await settle(follows);
                expect(await cropOf(window)).toEqual(await shown());
                const first = await place();

                // Taking over raises the window and gives it the keyboard, away from a window opened over it since.
                const activeNow = async () => Number((await exec("xdotool", ["getactivewindow"], { env })).stdout.trim());
                await settle(async () => {
                    const listed = (await desktopState()).list?.find((entry) => entry.title === `${title}-over`);
                    return listed !== undefined && (await activeNow()) === Number(listed.id);
                });
                expect(await activeNow()).not.toBe(Number(window));
                socket.send(JSON.stringify({ type: "control", driving: true }));
                await settle(async () => (await activeNow()) === Number(window));
                expect(await activeNow()).toBe(Number(window));

                // Moved, then resized: castd's crop goes with it.
                await exec("xdotool", ["windowmove", window, "400", "300"], { env });
                await settle(async () => (await place()).x !== first.x && (await follows()));
                expect((await place()).x).not.toBe(first.x);
                expect(await cropOf(window)).toEqual(await shown());
                await exec("xdotool", ["windowsize", window, "240", "90"], { env });
                await settle(async () => (await place()).width === 240 && (await follows()));
                expect((await cropOf(window))?.width).toBe(240);

                // Retitled: no property of the root changes; the watch an open view keeps on each window's own name says so.
                let renamed = false;
                const titleNow = async (): Promise<string | undefined> => (await desktopState()).list?.find((entry) => entry.id === window)?.title;
                const stopHearing = onRuntimeChange((domains) => {
                    if (domains.includes("desktop")) {
                        void titleNow().then((now) => {
                            renamed ||= now === `${title}-renamed`;
                        });
                    }
                });
                try {
                    await exec("xdotool", ["set_window", "--name", `${title}-renamed`, window], { env });
                    expect(await settle(() => renamed)).toBe(true);
                } finally {
                    stopHearing();
                }

                // Closed: `gone`, then the socket closes as finished.
                program.kill();
                await settle(() => wire.closed !== undefined);
                expect(wire.json.at(-1)).toEqual({ type: "gone" });
                expect(wire.closed).toBe(1000);
            } finally {
                program.kill();
                over?.kill();
                server.close();
            }
        },
        { timeout: 60_000 },
    );

    test(
        "goes on to its app's real window once the one it opened with closed, as an updater's does",
        async () => {
            const desk = await agentDesktop();
            const env = { ...process.env, DISPLAY: desk.display.name };
            // The app both windows say they are of; xmessage says nothing itself.
            const app = spawn("sleep", ["60"], { stdio: "ignore" });
            const shows = async (title: string, geometry: string) => {
                const program = spawn("xmessage", ["-title", title, "-geometry", geometry, title], { env, stdio: "ignore" });
                let id: string | undefined;
                await settle(async () => {
                    id = (await desktopState()).list?.find((window) => window.title === title)?.id;
                    return id !== undefined;
                });
                if (id === undefined) {
                    throw new Error(`the desktop never listed ${title}`);
                }
                await exec("xprop", ["-id", id, "-f", "_NET_WM_PID", "32c", "-set", "_NET_WM_PID", String(app.pid)], { env });
                return { id, program };
            };
            const server = await stand();
            const updater = await shows(`updater-${process.pid}`, "300x120+100+150");
            await exec("xprop", ["-id", updater.id, "-f", "_NET_WM_WINDOW_TYPE", "32a", "-set", "_NET_WM_WINDOW_TYPE", "_NET_WM_WINDOW_TYPE_SPLASH"], { env });
            let real: Awaited<ReturnType<typeof shows>> | undefined;
            try {
                const { wire } = await server.open(`window=${updater.id}`);
                const windows = () => wire.json.filter((message) => message.type === "window").map((message) => message["window"]);
                await settle(async () => (await cropOf(updater.id)) !== undefined);
                expect(windows()).toEqual([]);
                updater.program.kill();
                await settle(() => windows().length === 1);
                expect(windows()).toEqual([null]);
                real = await shows(`real-${process.pid}`, "400x200+300+250");
                await settle(() => windows().length === 2);
                expect(windows()).toEqual([null, real.id]);
                // The same picture, moved: the viewer's media socket stays.
                await settle(async () => (await cropOf(updater.id))?.width === 400);
                expect(await cropOf(updater.id)).toMatchObject({ width: 400, height: 200 });
                real.program.kill();
                app.kill();
                await settle(() => wire.closed !== undefined);
                expect(wire.json.at(-1)).toEqual({ type: "gone" });
            } finally {
                updater.program.kill();
                real?.program.kill();
                app.kill();
                server.close();
            }
        },
        { timeout: 60_000 },
    );

    test("a view asked for a window that is not there says so and closes, and one that took the desktop lets go as it closes", async () => {
        await agentDesktop();
        const server = await stand();
        try {
            const missing = await server.open("window=0x7ffffff0");
            await settle(() => missing.wire.closed !== undefined);
            expect(missing.wire.json.at(-1)).toEqual({ type: "gone" });
            expect(missing.wire.closed).toBe(1000);
            const malformed = await server.open("window=-root");
            await settle(() => malformed.wire.closed !== undefined);
            expect(malformed.wire.json).toEqual([{ type: "gone" }]);
            expect(malformed.wire.closed).toBe(1000);
            // The agent is held out while the view that took the desktop is open, and let back in as it closes.
            const { socket, wire } = await server.open("");
            await settle(() => wire.json.some((message) => message.type === "media"));
            socket.send(JSON.stringify({ type: "control", driving: true }));
            await settle(() => ownerHolds());
            expect(ownerHolds()).toBe(true);
            socket.close();
            await settle(() => !ownerHolds());
            expect(ownerHolds()).toBe(false);
        } finally {
            server.close();
        }
    });
});
