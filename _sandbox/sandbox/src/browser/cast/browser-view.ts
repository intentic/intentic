import { upgradeWebSocket } from "@hono/node-server";
import type { WSContext } from "hono/ws";
import {
    answerBrowserDialog,
    browserSessionContext,
    browserSessionDisplayKey,
    browserSessionFront,
    browserSessionPage,
    browserSessionState,
    holdBrowserSession,
    pickBrowserPage,
} from "../sessions/browser-sessions.js";
import { streamWindow, watchWindow } from "../state/window-feed.js";
import type { BrowserViewServerMessage } from "@intentic/sandbox-contract/browser-wire";
import { OWN_BROWSER_SESSION } from "../sessions/own-browser.js";
import { startLiveView, type LiveView } from "./live-view.js";
import { createPointer, inspectAt, type Pointer } from "../pointing/element-inspect.js";
import type { ScreencastClientMessage } from "./screencast.js";
import type { Services } from "../../composition.js";
import { redeemTicket } from "../../auth/tokens/ws-tickets.js";
import { parseJsonOr } from "@intentic/base/json";

// The socket the handlers below answer on, named once so each of them does not repeat hono's generic.
type Socket = WSContext;


// The socket as live-view.ts sees it; `backlog` is what it holds unsent, read off the raw ws.
const sinkOf = (ws: Socket) => ({
    send: (data: string | Uint8Array<ArrayBuffer>) => ws.send(data),
    backlog: () => (ws.raw as { bufferedAmount?: number } | undefined)?.bufferedAmount ?? 0,
});

// The half of a view socket answered by the session rather than the view: a tab and a dialog belong to the browser,
// which the session tracks (browser-sessions.ts) whether anyone is watching or not. Returns whether it handled the
// frame.
const answerSession = async (session: string, message: ScreencastClientMessage): Promise<boolean> => {
    switch (message.type) {
        case "closeTab":
            // Closing what is already gone is the outcome asked for; the strip relists either way.
            await browserSessionPage(session, message.pageId)
                ?.close()
                .catch(() => undefined);
            return true;
        case "dialog":
            await answerBrowserDialog(session, message.accept, message.text);
            return true;
        case "navigate":
            // A tab named by id goes there whichever tab the picture shows, which a `bind` sent just before may not have
            // reached yet; not awaited past the commit, as live-view.ts steers. Unnamed, it is the view's.
            if (message.pageId === undefined) {
                return false;
            }
            void browserSessionPage(session, message.pageId)
                ?.goto(message.url, { waitUntil: "commit" })
                // allow(silent-catch): Chromium shows its own error page for an address that goes nowhere
                .catch(() => undefined);
            return true;
        default:
            return false;
    }
};

// The half of a view socket that asks the page shown and changes nothing about the view: what it has selected (Ctrl+C
// over the picture), the entry picked from a drop-down the CLIENT drew (frames path only), and Point mode's element at a
// point and still of a part. Each asking frame is answered even with nothing found, since the editor waits on it.
// Returns whether it handled the frame.
export const answerView = async (
    view: LiveView | undefined,
    pointer: Pointer | undefined,
    message: ScreencastClientMessage,
    send: (data: string) => void,
): Promise<boolean> => {
    switch (message.type) {
        case "selection":
            send(JSON.stringify({ type: "selection", text: (await view?.selection()) ?? "" }));
            return true;
        case "selectOption":
            await view?.chooseOption(message.index);
            return true;
        case "inspect": {
            const page = view?.page();
            const cdp = page === undefined ? undefined : await pointer?.session(page);
            const found = cdp === undefined ? { url: "", title: "", viewport: { width: 0, height: 0 } } : await inspectAt(cdp, message.x, message.y, message.picture);
            send(JSON.stringify({ type: "inspected", id: message.id, ...found } satisfies BrowserViewServerMessage));
            return true;
        }
        case "capture": {
            // allow(silent-catch): a page closing under the grab gives no still, which the answer says by having none.
            const still = await view?.capture(message.rect, message.picture).catch(() => undefined);
            const answer: BrowserViewServerMessage = { type: "captured", id: message.id };
            if (still !== undefined) {
                answer.mime = still.mime;
                answer.data = still.bytes.toString("base64");
            }
            send(JSON.stringify(answer));
            return true;
        }
        default:
            return false;
    }
};

// /system/browser-view: watches the agent's browser, and lets the user take the wheel. Same wire and pictures as
// /system/browser-profile, pointed at a different browser. Read-only only because the client sends no input until the
// user takes over; closing the socket stops the picture, not the turn's browser.
export const createBrowserViewRoute = (services: Services) =>
    upgradeWebSocket((c) => {
        let view: LiveView | undefined;
        // The CDP sessions the person's pointing reads the page through (Point mode), opened on the first point.
        let pointer: Pointer | undefined;
        let closed = false;
        let unregisterAccess: (() => void) | undefined;
        let releaseBrowser: (() => void) | undefined;
        // Sends the window whole as `state` on every change, so this viewer's tabs and picture agree (window-feed.ts).
        let stopState: (() => void) | undefined;
        // The session this socket watches, read once in onOpen and needed again by every `bind` frame.
        let session = "";
        // Settled once onOpen is done, whichever way it went. Hono hands frames over without waiting for onOpen, and the
        // client says which tab to show, its box and its device the moment the socket opens: those frames wait for the
        // view here rather than finding none and being dropped, which left the picture on the agent's tab under a strip
        // that showed the one picked.
        let attachedNow: () => void = () => undefined;
        const attached = new Promise<void>((resolve) => {
            attachedNow = resolve;
        });

        const openedAt = Date.now();
        // Debug lines naming the session, and whether it is the person's own window or an agent's: which picture a
        // viewer was on is otherwise in no log when one looks wrong.
        const debug = (fields: Record<string, unknown>, message: string): void =>
            services.logger.debug({ session, window: session === OWN_BROWSER_SESSION ? "own" : "agent", ...fields }, message);

        const cleanup = async (): Promise<void> => {
            if (closed) {
                return;
            }
            closed = true;
            unregisterAccess?.();
            unregisterAccess = undefined;
            stopState?.();
            stopState = undefined;
            releaseBrowser?.();
            releaseBrowser = undefined;
            const [pointing, open] = [pointer, view];
            pointer = undefined;
            view = undefined;
            await pointing?.stop();
            await open?.stop();
            if (open !== undefined) {
                debug({ openMs: Date.now() - openedAt }, "browser-view: closed");
            }
        };

        // A tab the person picked, brought in front for every viewer of the window; an unknown page id means the tab
        // closed since the viewer last heard.
        const onBind = async (pageId: string, ws: Socket): Promise<void> => {
            const page = await pickBrowserPage(session, pageId);
            if (page === undefined) {
                ws.send(JSON.stringify({ type: "gone", pageId }));
                return;
            }
            debug({ pageId }, "browser-view: tab picked");
            await view?.bind(page);
        };

        // Conversation-level half of this socket (keepalive, streaming, selection, visibility), split from the input
        // half: this one answers for the view, not the browser. Returns whether it handled the frame.
        const handleView = async (message: ScreencastClientMessage, ws: Socket): Promise<boolean> => {
            switch (message.type) {
                case "ping":
                    // Keepalive against tunnel idle-reaping, answered before attach so a slow start isn't read as a
                    // dead socket.
                    ws.send(JSON.stringify({ type: "pong" }));
                    return true;
                case "pause":
                case "resume":
                    // Nobody is looking: video kills the encoder outright; frames just holds the binding, sending
                    // nothing.
                    releaseBrowser?.();
                    releaseBrowser = message.type === "resume" ? holdBrowserSession(session) : undefined;
                    await view?.setPaused(message.type === "pause");
                    return true;
                case "bind":
                    await onBind(message.pageId, ws);
                    return true;
                default:
                    return false;
            }
        };

        const handleControl = async (message: ScreencastClientMessage, ws: Socket): Promise<boolean> =>
            (await handleView(message, ws)) || (await answerView(view, pointer, message, (data) => ws.send(data))) || answerSession(session, message);

        // Redeems the ticket and attaches the view: onOpen's whole body, apart so onOpen can settle `attached` on every
        // way out of it.
        const attach = async (ws: Socket): Promise<void> => {
            const url = new URL(c.req.url);
            try {
                // The agent's browser may be signed in as the owner; taking the wheel is operating, not watching.
                const caller = redeemTicket(services, url.searchParams, "maintainer");
                if (caller !== undefined) {
                    unregisterAccess = services.auth?.connections.register(caller, () => ws.close(1008, "authorization revoked"));
                }
            } catch (err) {
                services.logger.warn({ err }, "browser-view ticket rejected");
                ws.close(1008, "unauthorized");
                return;
            }
            session = url.searchParams.get("session") ?? "";
            releaseBrowser = holdBrowserSession(session);
            // Before the attach: the tabs can be drawn while Chromium is still starting.
            stopState = streamWindow(session, () => browserSessionState(session), (window) =>
                ws.send(JSON.stringify({ type: "state", session: window } satisfies BrowserViewServerMessage)),
            );
            // Awaited, not polled: a click can arrive before Chromium's first paint; this resolves once the attach
            // lands.
            const context = await browserSessionContext(session);
            if (closed) {
                return;
            }
            if (context === undefined) {
                ws.send(JSON.stringify({ type: "error", message: "That browser session is no longer running." }));
                ws.close(1000, "no session");
                return;
            }
            pointer = createPointer(context);
            try {
                // Display key decides the picture: castd's media socket where castd serves the display (this socket then
                // sends `media` and no picture), video off the display otherwise, and frames for a headless session.
                const display = browserSessionDisplayKey(session);
                const opened = await startLiveView(
                    context,
                    display ?? "",
                    sinkOf(ws),
                    (reason) => {
                        services.logger.warn({ reason }, "browser-view stream failed");
                    },
                    {
                        front: { page: () => browserSessionFront(session), watch: (changed) => watchWindow(session, changed) },
                        log: debug,
                        media: url.searchParams.get("media") === "1",
                    },
                );
                // Left while it was still opening, when cleanup had no view to stop yet: left running, its timers and the
                // window's watchers would go on for the daemon's life.
                if (closed) {
                    await opened.stop();
                    return;
                }
                view = opened;
                debug({ display }, "browser-view: opened");
            } catch (err) {
                services.logger.warn({ err }, "browser-view attach failed");
                ws.send(JSON.stringify({ type: "error", message: "Couldn't attach to that browser." }));
                await cleanup();
                ws.close(1011, "attach failed");
            }
        };

        return {
            onOpen: async (_event, ws) => {
                try {
                    await attach(ws);
                } finally {
                    attachedNow();
                }
            },
            onMessage: async (event, ws) => {
                if (closed) {
                    return;
                }
                const message = parseJsonOr(String(event.data), undefined) as ScreencastClientMessage | undefined;
                if (message === undefined) {
                    return;
                }
                // A ping is answered before attach, so a slow start isn't read as a dead socket; the rest is for the view.
                if (message.type !== "ping") {
                    await attached;
                    if (closed) {
                        return;
                    }
                }
                // Control first; whatever it does not claim is a pointer or a keystroke for the browser.
                if (!(await handleControl(message, ws))) {
                    await view?.input(message);
                }
            },
            onClose: () => {
                void cleanup();
            },
            onError: () => {
                void cleanup();
            },
        };
    });
