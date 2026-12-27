import { upgradeWebSocket } from "@hono/node-server";
import { clamp } from "@intentic/base/format";
import { errorMessage } from "@intentic/base/errors";
import type { WSContext } from "hono/ws";
import { z } from "zod";
import { admitWindow } from "../auth/tokens/ws-tickets.js";
import { regionsEqual, type Region } from "../browser/cast/region.js";
import { watchXEvents } from "../browser/events/x-events.js";
import { refuseWithoutMedia } from "../browser/cast/live-view.js";
import type { Services } from "../composition.js";
import {
    agentDesktop,
    type AgentDesktop,
    desktopWatched,
    onDesktopWindows,
    ownerHoldOpen,
    ownerHolds,
    readWindowPlace,
    windowListed,
} from "./agent-desktop.js";
import { appWindowsOn, type WindowHeir, windowHeir } from "./app-windows.js";
import { parseJsonWith } from "@intentic/base/json";
import { type DesktopMedia, startDesktopMedia } from "./desktop-media.js";

/* /system/desktop-view shows the sandbox's desktop on a media socket of its own (desktop-media.ts), which carries the picture and the owner's
 * hands; this socket hands out that socket's tokens and says who holds the desktop. Owner control holds out agent input until handback or close.
 * window=<list id> crops to a window, follows it as it moves and raises it for keys. When it closes the view goes on to
 * the window its app puts in its place (app-windows.ts), saying `window` with its id, null while there is none yet; with
 * none to come it sends gone/1000.
 * Client JSON: ping, pause/resume, media, control. Server: media, pong, held owner changes, window, gone, error. */

type Socket = WSContext;

// Every message the view sends, read at the socket: a frame of any other shape is dropped.
const DesktopViewMessageSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("ping") }),
    z.object({ type: z.literal("pause") }),
    z.object({ type: z.literal("resume") }),
    // A fresh `media` now (desktop-media.ts).
    z.object({ type: z.literal("media") }),
    z.object({ type: z.literal("control"), driving: z.boolean() }),
]);

type DesktopViewMessage = z.infer<typeof DesktopViewMessageSchema>;

const messageIn = (data: string): DesktopViewMessage | undefined => {
    // A frame that is not JSON is not a message, and dropping it is the answer.
    return parseJsonWith(data, DesktopViewMessageSchema);
};

/* One window's picture. The encoder wants an even width and height (libx264 in yuv420p), and castd can only crop to what
   is on the screen, so a window hanging off an edge is shown as the part of it that is not. */

const even = (value: number): number => value - (value % 2);

export interface Place {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

// The rectangle of the screen a window's picture is: the window's inside, cut to the screen, at least 2×2 and even.
export const windowRegion = (place: Place, screen: { readonly width: number; readonly height: number }): Region => {
    const left = clamp(Math.round(place.x), 0, screen.width - 2);
    const top = clamp(Math.round(place.y), 0, screen.height - 2);
    const right = clamp(Math.round(place.x + place.width), left + 2, screen.width);
    const bottom = clamp(Math.round(place.y + place.height), top + 2, screen.height);
    return { x: left, y: top, width: even(right - left), height: even(bottom - top), scale: 1 };
};

// How many looks in a row may find a window off the window manager's list before it counts as closed, for a window the
// list never named while the view watched it: one look could be of a list read a moment before the window joined it.
// A window the list did name is gone at the first look that finds it off.
const UNLISTED_LOOKS = 2;

export interface WindowFollower {
    // One look now (and one more for each burst of events that came in during it).
    readonly follow: () => Promise<void>;
    readonly stop: () => void;
}

// Follows one window for its view: looks where it is on each event that says it may have moved, the window's own
// (ConfigureNotify, the synthetic one the window manager sends on a move included; UnmapNotify, DestroyNotify) and the
// window manager's list changing. `moved` hears each new place, `gone` that it closed; a look while `paused` waits for
// the next one. A read that failed for another reason changes nothing, and the next event asks again.
const windowFollower = (
    desk: AgentDesktop,
    id: string,
    on: { readonly moved: (region: Region) => void; readonly gone: () => void; readonly paused: () => boolean },
): WindowFollower => {
    let stopped = false;
    let following = false;
    let again = false;
    let unlisted = 0;
    let seenListed = false;
    let last: Region | undefined;
    const look = async (): Promise<void> => {
        const listed = windowListed(id);
        seenListed ||= listed === true;
        unlisted = listed === false ? unlisted + 1 : 0;
        const place = listed === false && (seenListed || unlisted >= UNLISTED_LOOKS) ? "gone" : await readWindowPlace(desk.display, id);
        if (stopped || place === undefined) {
            return;
        }
        if (place === "gone") {
            on.gone();
            return;
        }
        const next = windowRegion(place, desk.display);
        if (last === undefined || !regionsEqual(last, next)) {
            last = next;
            on.moved(next);
        }
    };
    const follow = async (): Promise<void> => {
        if (following) {
            again = true;
            return;
        }
        following = true;
        try {
            // Looks back to back only while events keep coming in during them.
            for (;;) {
                again = false;
                await look();
                if (!again || stopped) {
                    return;
                }
            }
        } finally {
            following = false;
        }
    };
    const moved = (): void => {
        if (!stopped && !on.paused()) {
            void follow();
        }
    };
    const stopEvents = watchXEvents(desk.display.name, id, ["structure"], moved, moved);
    const stopList = onDesktopWindows(moved);
    return {
        follow,
        stop: () => {
            stopped = true;
            stopEvents?.();
            stopList();
        },
    };
};

// Taking over a window's view brings that window up and gives it the keyboard, the way the agent's focus_window does,
// so what the owner types goes where they are looking.
const raiseWindow = async (desk: AgentDesktop | undefined, only: string | undefined, services: Services): Promise<void> => {
    if (desk === undefined || only === undefined) {
        return;
    }
    try {
        await desk.screen.focusWindow(only);
    } catch (err) {
        services.logger.warn({ err }, "desktop-view could not raise its window");
    }
};

// What `window=` may say: an X window id as wmctrl spells it, or as a number. Anything else names no window.
const WINDOW_ID = /^(0x[0-9a-f]{1,8}|\d{1,10})$/i;

export const windowParam = (params: URLSearchParams): string | undefined | "invalid" => {
    const asked = params.get("window");
    if (asked === null) {
        return undefined;
    }
    return WINDOW_ID.test(asked) ? asked : "invalid";
};

export const createDesktopViewRoute = (services: Services) =>
    upgradeWebSocket((c) => {
        let desk: AgentDesktop | undefined;
        let closed = false;
        let paused = false;
        // Whether THIS view took the desktop: the agent is held out of it until the view hands it back or closes, however
        // long since the owner's last input, since the daemon never sees the keys a media socket carries.
        let hold: (() => void) | undefined;
        let unregisterAccess: (() => void) | undefined;
        // The window this view shows alone, by id; undefined for the whole desktop.
        let only: string | undefined;
        // Follows a window's view's window (windowFollower), and watches for the one that takes its place; stopped with the
        // view.
        let follower: WindowFollower | undefined;
        let heir: WindowHeir | undefined;
        // The window the viewer was last told it sees: the one it asked for, until that closed.
        let told: string | undefined;
        let unwatch: (() => void) | undefined;
        // The picture, opened where the view first knows it is, and the part of the screen it is of.
        let media: DesktopMedia | undefined;
        let opening = false;
        let region: Region | undefined;

        const announceHold = (ws: Socket): void => {
            ws.send(JSON.stringify({ type: "held", owner: ownerHolds() }));
        };

        const cleanup = (): void => {
            if (closed) {
                return;
            }
            closed = true;
            follower?.stop();
            heir?.stop();
            media?.stop();
            unwatch?.();
            unregisterAccess?.();
            // A view closed mid-drive hands the desktop back at once.
            hold?.();
        };

        // Said, then the socket closed: a view of nothing has nothing more to send.
        const end = (ws: Socket, last: { readonly type: "gone" } | { readonly type: "error"; readonly message: string }, code: number, closing: string): void => {
            if (closed) {
                return;
            }
            ws.send(JSON.stringify(last));
            cleanup();
            ws.close(code, closing);
        };
        const gone = (ws: Socket): void => end(ws, { type: "gone" }, 1000, "window closed");
        const refuse = (ws: Socket, reason: string): void => {
            services.logger.warn({ reason, window: only }, "desktop-view: no live picture");
            end(ws, { type: "error", message: reason }, 1000, "no live picture");
        };

        // The picture is of `next` from now on: opened there the first time, moved there after.
        const show = async (ws: Socket, at: AgentDesktop, next: Region): Promise<void> => {
            region = next;
            if (media !== undefined) {
                await media.moveTo(next);
                return;
            }
            if (opening) {
                return;
            }
            opening = true;
            const opened = await startDesktopMedia(at.display, only, next, (text) => ws.send(text), () => hold !== undefined);
            if ("refusal" in opened) {
                refuse(ws, opened.refusal);
                return;
            }
            media = opened;
            if (closed) {
                media.stop();
                return;
            }
            // Where the window went while castd was starting.
            await media.moveTo(region);
        };

        // Shows the window `id` and follows it, and once it closed, the one its app puts in its place.
        const showWindow = async (ws: Socket, at: AgentDesktop, id: string): Promise<void> => {
            only = id;
            const next = windowHeir(appWindowsOn(at), id);
            heir = next;
            const here = windowFollower(at, id, {
                moved: (place) =>
                    void show(ws, at, place).then(() => {
                        // Not for a move still under way as the window closed: it is no longer the one shown.
                        if (!closed && follower === here && told !== id) {
                            told = id;
                            ws.send(JSON.stringify({ type: "window", window: id }));
                        }
                    }),
                gone: () => {
                    here.stop();
                    follower = undefined;
                    void handOver(ws, at, next);
                },
                paused: () => paused,
            });
            follower = here;
            await here.follow();
        };
        const handOver = async (ws: Socket, at: AgentDesktop, from: WindowHeir): Promise<void> => {
            if (from.hopeful()) {
                told = undefined;
                ws.send(JSON.stringify({ type: "window", window: null }));
            }
            const id = await from.next();
            from.stop();
            if (closed) {
                return;
            }
            if (id === undefined) {
                gone(ws);
                return;
            }
            await showWindow(ws, at, id);
            if (hold !== undefined) {
                await raiseWindow(at, id, services);
            }
        };

        // The view took the desktop, or handed it back.
        const onControl = (driving: boolean, ws: Socket): void => {
            if (driving !== (hold !== undefined)) {
                hold?.();
                hold = driving ? ownerHoldOpen() : undefined;
                media?.changeHands(driving ? "another view took control of the desktop" : "control of the desktop was handed back");
            }
            if (driving) {
                void raiseWindow(desk, only, services);
            }
            announceHold(ws);
        };

        return {
            onOpen: async (_event, ws) => {
                const params = new URL(c.req.url).searchParams;
                // Refused, or revoked later: deaf at once, since a caller that ignores the close frame keeps sending for a while.
                const shut = (code: number, reason: string): void => {
                    cleanup();
                    ws.close(code, reason);
                };
                unregisterAccess = admitWindow(services, params, { close: shut }, "desktop-view");
                if (unregisterAccess === undefined) {
                    return;
                }
                const asked = windowParam(params);
                if (asked === "invalid") {
                    // An id no window could have names nothing on the desktop, which is what `gone` says.
                    gone(ws);
                    return;
                }
                only = asked;
                const unseen = refuseWithoutMedia(params);
                if (unseen !== undefined) {
                    refuse(ws, unseen.refusal);
                    return;
                }
                let at: AgentDesktop;
                try {
                    // Opening the view starts the desktop: the owner asking to see it is asking to use it.
                    at = await agentDesktop();
                } catch (err) {
                    end(ws, { type: "error", message: `The desktop could not start: ${errorMessage(err)}` }, 1011, "no desktop");
                    return;
                }
                if (closed) {
                    return;
                }
                desk = at;
                unwatch = desktopWatched();
                announceHold(ws);
                if (only === undefined) {
                    await show(ws, at, { x: 0, y: 0, width: at.display.width, height: at.display.height, scale: 1 });
                    return;
                }
                // The first look finds the window (or that it is gone), and the picture opens there; later looks follow it.
                told = only;
                await showWindow(ws, at, only);
            },
            onMessage: (event, ws) => {
                if (closed) {
                    return;
                }
                const message = messageIn(String(event.data));
                if (message === undefined) {
                    return;
                }
                switch (message.type) {
                    case "ping":
                        ws.send(JSON.stringify({ type: "pong" }));
                        return;
                    case "pause":
                        paused = true;
                        return;
                    case "resume":
                        paused = false;
                        // What moved while paused was not followed: one look now.
                        void follower?.follow();
                        return;
                    case "media":
                        media?.resend();
                        return;
                    case "control":
                        onControl(message.driving, ws);
                        return;
                }
            },
            onClose: cleanup,
            onError: cleanup,
        };
    });
