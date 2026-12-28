import { upgradeWebSocket } from "@hono/node-server";
import type { BrowserViewClientMessage } from "@intentic/sandbox-contract/browser-wire";
import { isKindOf, SANDBOX_BROWSER_KINDS } from "@intentic/sandbox-contract/policy/capabilities/capability-kinds";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { errorMessage } from "@intentic/base/errors";
import type { WSContext } from "hono/ws";
import type { BrowserContext, Page } from "playwright";
import { CHROMIUM_WINDOW_ARGS, type Display, ensureDisplay } from "../cast/display.js";
import { placeWindow } from "../cast/region.js";
import { refuseWithoutMedia, startLiveView, type LiveView } from "../cast/live-view.js";
import { armPasskeys } from "../tools/passkeys.js";
import { resolveProfileExit } from "./browser-exit.js";
import { type BrowserFingerprint, browserFingerprint } from "./fingerprint.js";
import { launchOwnerBrowser, type OwnerBrowser } from "./owner-browser.js";
import { type TakenProfile, takeProfile } from "./sharing/profile-takeover.js";
import { readyProtectedVideo } from "./protected-video.js";
import { launchSessionDir, markConnected, passkeyPath, profileOwner } from "./session-store.js";
import { stealthInit } from "./stealth.js";
import { openingPage } from "../state/page-paint.js";
import type { Services } from "../../composition.js";
import { admitWindow } from "../../auth/tokens/ws-tickets.js";
import { browserUrls, contributionKey, contributionRegistry } from "../../capabilities/contributions.js";
import { identityLoginUrl } from "../../capabilities/handlers/identity.handler.js";
import { defineRawRoutes } from "../../http/raw-route-server.js";
import { parseJsonOr } from "@intentic/base/json";

type Socket = WSContext;

// Where an entry's window starts, signing in and browsing, or why it has nowhere to.
const startPagesOf = async (
    services: Services,
    capability: Extract<Capability, { kind: "browser" | "identity" }>,
): Promise<{ readonly loginUrl: string; readonly homeUrl: string } | { readonly refusal: string }> => {
    if (capability.kind === "identity") {
        // An identity's site is its own email provider; login and browse both start at its landing page.
        const login = identityLoginUrl(capability.config);
        return { loginUrl: login, homeUrl: login };
    }
    // Requires an enabled extension declaring this platform; same registry the browser handler resolves against.
    const contribution = (await contributionRegistry(services)).get(contributionKey("browser", capability.config.platform));
    if (contribution === undefined || contribution.spec.kind !== "browser") {
        return { refusal: "invalid platform" };
    }
    // A missing pair means a rotted install: the entry's add would otherwise have failed.
    return browserUrls(contribution.spec, capability.config) ?? { refusal: "this connection has no page to open: re-add it" };
};

// What a window of the entry `id` opens: the profile it lives in and its pages, or why it has none.
const entryOf = async (
    services: Services,
    id: string,
): Promise<{ readonly profile: string; readonly loginUrl: string; readonly homeUrl: string } | { readonly refusal: string }> => {
    // Valid only if the manifest has a browser/identity entry with this id; an unlisted id has no profile to open.
    const capability = await services.capabilities.get(id);
    if (capability === undefined || !isKindOf(capability, SANDBOX_BROWSER_KINDS)) {
        return { refusal: "invalid capability" };
    }
    const pages = await startPagesOf(services, capability);
    // The session dir, passkeys, display and lock are all keyed to the entry's profileOwner.
    return "refusal" in pages ? pages : { ...pages, profile: profileOwner(capability) };
};

// The tab an entry's window opens its page in, with every tab of the window dressed first: the residual server tells
// patched, the security key armed, a popup placed.
const dressedTab = async (services: Services, context: BrowserContext, profile: string, fingerprint: BrowserFingerprint): Promise<Page> => {
    // Patches residual server tells (SwiftShader GPU, host core count) before first navigation.
    await context.addInitScript(stealthInit(fingerprint));
    // Ensures a page exists before the view starts; it then follows later pages and popups on its own.
    // The tab Chromium opened on about:blank; a profile may also restore older tabs behind it.
    const page = context.pages().find((candidate) => candidate.url() === "about:blank") ?? (await context.newPage());
    // Security key armed before first navigation; an identity's accounts share one key, as they share cookies.
    const storePath = passkeyPath(services.workspace.root, profile);
    const arm = (target: Page): void => {
        void armPasskeys(context, target, storePath, (err: unknown) =>
            services.logger.error({ err, store: storePath }, "browser-profile: a passkey could not be saved"),
        ).catch((err: unknown) => services.logger.warn({ err }, "browser-profile: passkey arm failed"));
        // A sign-in popup (an OAuth window) goes over the page it came from, where the owner looks.
        void placeWindow(context, target).catch(() => undefined);
    };
    context.on("page", arm);
    arm(page);
    return page;
};

// WebSocket route opening one connected account's or identity's browser window in profileOwner's persistent profile;
// authorized via token+connect query params, exempt from bearer middleware. An identity's accounts share one browser.
// login: opens the sign-in page; marks the session connected when the owner finishes.
// browse: opens the home page in an already-signed-in profile; marks nothing.
const createBrowserProfileRoute = (services: Services) =>
    upgradeWebSocket((c) => {
        // Capability id of the entry this window drives; marked connected on done.
        let account: string | undefined;
        let taken: TakenProfile | undefined;
        let owned: OwnerBrowser | undefined;
        let view: LiveView | undefined;
        let closed = false;
        let unregisterAccess: (() => void) | undefined;
        // True for login mode (finishing marks the account connected); false for browse (finishing just closes).
        let signingIn = true;
        // Settled once onOpen is done, whichever way it went. Hono hands frames over without waiting for onOpen, and the
        // client sends its box, its device and its first keystrokes while the window is still launching: those wait for
        // the view here rather than finding none and being dropped without a word.
        const { promise: attached, resolve: attachedNow } = Promise.withResolvers<void>();

        const cleanup = async (): Promise<void> => {
            if (closed) {
                return;
            }
            closed = true;
            unregisterAccess?.();
            unregisterAccess = undefined;
            const open = view;
            view = undefined;
            await open?.stop();
            try {
                await owned?.close();
            } catch (err) {
                services.logger.warn({ err }, "browser-profile: browser close failed");
            }
            taken?.release();
        };

        // Closes before marking connected so Chromium flushes cookies to disk first; browse mode only closes.
        const onDone = async (ws: Socket): Promise<void> => {
            const finished = account;
            await cleanup();
            if (signingIn && finished !== undefined) {
                await markConnected(services.workspace.root, finished);
            }
            ws.send(JSON.stringify({ type: "saved" }));
            ws.close(1000, "done");
        };

        // Window-level messages (finishing, clipboard) only.
        const handleWindow = async (message: BrowserViewClientMessage, ws: Socket): Promise<boolean> => {
            if (message.type === "ping") {
                // Keepalive, and the window's proof the socket is not half-open: a still sign-in page sends no frames.
                ws.send(JSON.stringify({ type: "pong" }));
                return true;
            }
            if (message.type === "done") {
                await onDone(ws);
                return true;
            }
            if (message.type === "selection") {
                // Always replies, even empty: client blocks the keystroke until this response arrives.
                ws.send(JSON.stringify({ type: "selection", text: (await view?.selection()) ?? "" }));
                return true;
            }
            return false;
        };

        // Says why there is no window, in the owner's words, and lets go of everything opened for it.
        const giveUp = async (ws: Socket, message: string, closing: string): Promise<void> => {
            ws.send(JSON.stringify({ type: "error", message }));
            await cleanup();
            ws.close(1011, closing);
        };

        // The window's live picture. False when there is none to open a page in: the owner was told why, or left while
        // castd was starting, when cleanup had no view to stop yet.
        const show = async (ws: Socket, browser: OwnerBrowser, profile: string, display: Display): Promise<boolean> => {
            const opened = await startLiveView(browser.context, profile, display, ws, { endpoint: browser.endpoint });
            if ("refusal" in opened) {
                services.logger.warn({ capability: account, reason: opened.refusal }, "browser-profile: no live picture");
                await giveUp(ws, opened.refusal, "no live picture");
                return false;
            }
            view = opened;
            if (closed) {
                await view.stop();
            }
            return !closed;
        };

        // Redeems the ticket and starts the window: onOpen's whole body, apart so onOpen can settle `attached` on every way
        // out of it.
        const open = async (ws: Socket): Promise<void> => {
            const params = new URL(c.req.url).searchParams;
            // Refused, or revoked later: deaf at once, since a caller that ignores the close frame keeps sending for a while.
            const shut = (code: number, reason: string): void => {
                void cleanup();
                ws.close(code, reason);
            };
            unregisterAccess = admitWindow(services, params, { close: shut }, "browser-profile");
            if (unregisterAccess === undefined) {
                return;
            }
            const requested = params.get("capability") ?? "";
            const entry = await entryOf(services, requested);
            if ("refusal" in entry) {
                ws.close(1008, entry.refusal);
                return;
            }
            const unseen = refuseWithoutMedia(params);
            if (unseen !== undefined) {
                await giveUp(ws, unseen.refusal, "no live picture");
                return;
            }
            signingIn = params.get("mode") !== "browse";
            // loginUrl and homeUrl can differ: sites like YouTube sign in on a different domain than their home
            // page.
            const startUrl = signingIn ? entry.loginUrl : entry.homeUrl;
            const { profile } = entry;
            taken = takeProfile(profile);
            if (taken === undefined) {
                ws.close(1008, "this browser is already open in another window");
                return;
            }
            account = requested;
            await taken.free;
            // Left meanwhile: the profile is given back already, and may be another window's by now.
            if (closed) {
                return;
            }
            // Refuses to open if the bound exit can't be resolved, rather than logging in from the sandbox's own
            // address.
            const bound = await resolveProfileExit(await services.capabilities.list(), profile).catch((error: unknown) => ({
                refusal: `its exit could not be resolved (${errorMessage(error)})`,
            }));
            if (bound !== undefined && "refusal" in bound) {
                await giveUp(ws, bound.refusal, "exit unavailable");
                return;
            }
            const boundExit = bound?.exit;
            let playwright: typeof import("playwright");
            try {
                playwright = await import("playwright");
            } catch {
                await giveUp(ws, "browser not installed, rebuild the sandbox (Environment card) first", "browser missing");
                return;
            }
            try {
                // Headed, not headless: anti-bot WAFs block it, and the display is the owner's picture, so it's
                // exclusive.
                const display = await ensureDisplay(profile);
                // Same seed as the agent's browser fingerprint: a device change mid-session triggers a logout or
                // captcha.
                const fingerprint = await browserFingerprint(services.workspace.root, profile, boundExit?.place);
                // Started plainly and attached afterwards (owner-browser.ts): a Playwright-launched window is
                // refused by sign-in risk checks that the same browser, started this way, passes.
                const executablePath = playwright.chromium.executablePath();
                const userDataDir = await launchSessionDir(services.workspace.root, profile);
                await readyProtectedVideo(services.workspace.root, userDataDir, executablePath, {
                    warn: (fields, message) => services.logger.warn(fields, message),
                });
                owned = await launchOwnerBrowser(playwright, {
                    executablePath,
                    userDataDir,
                    display: display.name,
                    // From the fingerprint's place: a bound profile claims its exit's country, unbound claims the
                    // sandbox's. Must match the proxy: an IP in Berlin under a New York clock is worse than no exit.
                    fingerprint,
                    proxy: boundExit?.proxy,
                    windowArgs: CHROMIUM_WINDOW_ARGS,
                    log: (fields, message) => services.logger.info({ capability: requested, mode: signingIn ? "login" : "browse", ...fields }, message),
                });
                const page = await dressedTab(services, owned.context, profile, fingerprint);
                const load = await openingPage(owned.context, page, services.logger, (message) => closed || ws.send(JSON.stringify(message)));
                if (!(await show(ws, owned, profile, display))) {
                    return;
                }
                // Doesn't fail on a slow page; the owner can interact once it paints.
                await load(startUrl);
            } catch (err) {
                services.logger.warn({ err }, "browser-profile launch failed");
                await giveUp(ws, err instanceof Error ? err.message : "failed to start the browser", "launch failed");
            }
        };

        return {
            onOpen: async (_event, ws) => {
                try {
                    await open(ws);
                } finally {
                    attachedNow();
                    // Left while it was still starting, when cleanup had no window to close yet: this one, left open,
                    // would keep the profile from everyone else, and its view's timers would go on for the daemon's life.
                    if (closed) {
                        const late = view;
                        view = undefined;
                        await late?.stop();
                        await owned?.close();
                    }
                }
            },
            onMessage: async (event, ws) => {
                if (closed) {
                    return;
                }
                const message = parseJsonOr(String(event.data), undefined) as BrowserViewClientMessage | undefined;
                if (message === undefined) {
                    return;
                }
                // A ping is answered before the window is up, so a slow launch isn't read as a dead socket; the rest
                // waits for the view (browser-view.ts has the same wait).
                if (message.type !== "ping") {
                    await attached;
                    if (view === undefined || closed) {
                        return;
                    }
                }
                // Window-level messages first; anything unclaimed is the view's (live-view.ts).
                if (!(await handleWindow(message, ws))) {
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

// A browser-kind capability's own Chromium: a WebSocket on the platform profile, same auth as the terminal.
export const browserProfileRawRoutes = defineRawRoutes((services: Services) => ({ "GET /system/browser-profile": createBrowserProfileRoute(services) }));
