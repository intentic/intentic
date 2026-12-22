import { upgradeWebSocket } from "@hono/node-server";
import { isKindOf, SANDBOX_BROWSER_KINDS } from "@intentic/sandbox-contract/policy/capabilities/capability-kinds";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { errorMessage } from "@intentic/base/errors";
import type { WSContext } from "hono/ws";
import type { Page } from "playwright";
import { chromiumWindowArgs, ensureDisplay } from "../cast/display.js";
import { placeWindow } from "../cast/region.js";
import { startLiveView, type LiveView } from "../cast/live-view.js";
import { armPasskeys } from "../tools/passkeys.js";
import type { ScreencastClientMessage } from "../cast/screencast.js";
import { resolveProfileExit } from "./browser-exit.js";
import { browserFingerprint } from "./fingerprint.js";
import { launchOwnerBrowser, type OwnerBrowser } from "./owner-browser.js";
import { type TakenProfile, takeProfile } from "./sharing/profile-takeover.js";
import { launchSessionDir, markConnected, passkeyPath, profileOwner } from "./session-store.js";
import { stealthInit } from "./stealth.js";
import type { Services } from "../../composition.js";
import { redeemTicket } from "../../auth/tokens/ws-tickets.js";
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
        let attachedNow: () => void = () => undefined;
        const attached = new Promise<void>((resolve) => {
            attachedNow = resolve;
        });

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

        // Window-level messages (finishing, clipboard) only; the picture is the whole display, so the address bar and
        // any drop-down are clickable directly, not redrawn.
        const handleWindow = async (message: ScreencastClientMessage, ws: Socket): Promise<boolean> => {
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

        // Redeems the ticket and starts the window: onOpen's whole body, apart so onOpen can settle `attached` on every way
        // out of it.
        const open = async (ws: Socket): Promise<void> => {
            const url = new URL(c.req.url);
            try {
                // Signing in adds a credential: requires the operating tier.
                const caller = redeemTicket(services, url.searchParams, "maintainer");
                if (caller !== undefined) {
                    unregisterAccess = services.auth?.connections.register(caller, () => ws.close(1008, "authorization revoked"));
                }
            } catch (err) {
                services.logger.warn({ err }, "browser-profile ticket rejected");
                ws.close(1008, "unauthorized");
                return;
            }
            // Valid only if the manifest has a browser/identity entry with this id; an unlisted id has no profile
            // to open.
            const requested = url.searchParams.get("capability") ?? "";
            const capability = await services.capabilities.get(requested);
            if (capability === undefined || !isKindOf(capability, SANDBOX_BROWSER_KINDS)) {
                ws.close(1008, "invalid capability");
                return;
            }
            const urls = await startPagesOf(services, capability);
            if ("refusal" in urls) {
                ws.close(1008, urls.refusal);
                return;
            }
            signingIn = url.searchParams.get("mode") !== "browse";
            // loginUrl and homeUrl can differ: sites like YouTube sign in on a different domain than their home
            // page.
            const startUrl = signingIn ? urls.loginUrl : urls.homeUrl;
            // The session dir, passkeys, display and lock are all keyed to the entry's profileOwner.
            const profile = profileOwner(capability);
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
                ws.send(JSON.stringify({ type: "error", message: bound.refusal }));
                await cleanup();
                ws.close(1011, "exit unavailable");
                return;
            }
            const boundExit = bound?.exit;
            let playwright: typeof import("playwright");
            try {
                playwright = await import("playwright");
            } catch {
                ws.send(JSON.stringify({ type: "error", message: "browser not installed, rebuild the sandbox (Environment card) first" }));
                await cleanup();
                ws.close(1011, "browser missing");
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
                owned = await launchOwnerBrowser(playwright, {
                    executablePath: playwright.chromium.executablePath(),
                    userDataDir: await launchSessionDir(services.workspace.root, profile),
                    display: display.name,
                    // From the fingerprint's place: a bound profile claims its exit's country, unbound claims the
                    // sandbox's. Must match the proxy: an IP in Berlin under a New York clock is worse than no exit.
                    fingerprint,
                    proxy: boundExit?.proxy,
                    // The corner region.ts keeps every window in (no window manager on Xvfb); the page fills the
                    // window, so picture coordinates map directly to XTEST clicks on the display.
                    windowArgs: chromiumWindowArgs(display),
                    log: (fields, message) => services.logger.info({ capability: requested, mode: signingIn ? "login" : "browse", ...fields }, message),
                });
                const ctx = owned.context;
                // Patches residual server tells (SwiftShader GPU, host core count) before first navigation.
                await ctx.addInitScript(stealthInit(fingerprint));
                // Ensures a page exists before the screencast starts; it then follows later pages and popups on its
                // own.
                // The tab Chromium opened on about:blank; a profile may also restore older tabs behind it.
                const page = ctx.pages().find((candidate) => candidate.url() === "about:blank") ?? (await ctx.newPage());
                // Security key armed before first navigation; an identity's accounts share one key, as they share
                // cookies.
                const storePath = passkeyPath(services.workspace.root, profile);
                const arm = (target: Page): void => {
                    void armPasskeys(ctx, target, storePath, (err: unknown) =>
                        services.logger.error({ err, store: storePath }, "browser-profile: a passkey could not be saved"),
                    ).catch((err: unknown) => services.logger.warn({ err }, "browser-profile: passkey arm failed"));
                    // A sign-in popup (an OAuth window) goes over the page it came from, where the owner looks.
                    void placeWindow(ctx, target).catch(() => undefined);
                };
                ctx.on("page", arm);
                arm(page);
                // Told to the owner, not just the log: a picture that stops without a word is a window that looks
                // alive and answers nothing, since this route has no frames path to fall back to.
                const sink = {
                    send: (data: string | Uint8Array<ArrayBuffer>) => ws.send(data),
                    backlog: () => (ws.raw as { bufferedAmount?: number } | undefined)?.bufferedAmount ?? 0,
                };
                view = await startLiveView(
                    ctx,
                    profile,
                    sink,
                    (reason) => {
                        services.logger.warn({ reason }, "browser-profile stream failed");
                        if (!closed) {
                            ws.send(JSON.stringify({ type: "error", message: `The browser's picture stopped: ${reason}` }));
                        }
                    },
                    { endpoint: owned.endpoint, media: url.searchParams.get("media") === "1", log: (fields, message) => services.logger.debug({ capability: requested, ...fields }, message) },
                );
                // Doesn't fail on a slow page; the owner can interact once it paints.
                await page.goto(startUrl, { waitUntil: "domcontentloaded" }).catch((err: unknown) => {
                    services.logger.warn({ err }, "browser-profile initial nav");
                });
            } catch (err) {
                services.logger.warn({ err }, "browser-profile launch failed");
                ws.send(JSON.stringify({ type: "error", message: err instanceof Error ? err.message : "failed to start the browser" }));
                await cleanup();
                ws.close(1011, "launch failed");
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
                const message = parseJsonOr(String(event.data), undefined) as ScreencastClientMessage | undefined;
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
                // Window-level messages first; anything unclaimed is pointer/keystroke input for live-view to route.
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
