import { readFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { errorMessage } from "@intentic/base/errors";
import { DesktopError } from "../types.js";
import { type DBusConnection, openSessionBus, sessionBusPath, Variant } from "./dbus.js";
import { isText } from "./dbus-wire.js";
import { request, text, Unanswered } from "./portal.js";

// What a portal request needs of a session bus, so a test can stand in for one.
export type RequestBus = Parameters<typeof request>[0];

/* THE SCREEN THROUGH THE SCREENSHOT PORTAL (2026-12-15). Under Wayland no program may read the screen on its own, and
   the desktops' own command-line tools (gnome-screenshot, spectacle, grim) are not installed on a stock Ubuntu 24.04,
   so a screenshot there needed the person to install one first. What every Wayland desktop with xdg-desktop-portal
   answers instead is org.freedesktop.portal.Screenshot. Asked with `interactive` off, xdg-desktop-portal (1.18) checks
   its permission store for the caller: a program outside a Flatpak has no app id, so GNOME shows "Allow Applications to
   Take Screenshots?" once, keeps the answer for every such program, and from then on answers at once. The portal writes
   the image to a file (GNOME: ~/Pictures/Screenshots) and answers its URI; it is read and deleted, so an agent's looks do
   not pile up in the person's pictures. It comes after the installed tools in `capture`, which answer without any
   question, so a desktop that worked before keeps working the same way. Seen working against a stand-in portal on a
   private bus; no GNOME or KDE desktop was at hand to try the real one. */

const SCREENSHOT = "org.freedesktop.portal.Screenshot";

// The first look shows the permission question, which waits for the person as long as the Remote Desktop dialog does.
const CONSENT_WAIT_MS = 120_000;
// After a question nobody answered, the portal is not asked again for this long, so each look does not wait two minutes.
const HOLD_BACK_MS = 60_000;

let heldBackUntil = 0;

const unanswered = (): string =>
    `nobody answered the desktop's question about letting applications take screenshots within ${CONSENT_WAIT_MS / 60_000} minutes, so it was taken down; ask the person to be at the computer and try again (it asks once)`;

// The portal's answer as an image, or why there is none, in words for the agent.
export const portalScreenshot = async (bus: RequestBus, waitMs: number = CONSENT_WAIT_MS): Promise<Buffer> => {
    if (Date.now() < heldBackUntil) {
        throw new DesktopError(unanswered());
    }
    let answer;
    try {
        answer = await request(
            bus,
            {
                interface: SCREENSHOT,
                member: "Screenshot",
                signature: "sa{sv}",
                body: (handle) => [
                    "",
                    new Map([
                        ["handle_token", text(handle)],
                        ["interactive", new Variant("b", false)],
                        ["modal", new Variant("b", false)],
                    ]),
                ],
            },
            waitMs,
        );
    } catch (error) {
        if (error instanceof Unanswered) {
            heldBackUntil = Date.now() + HOLD_BACK_MS;
            throw new DesktopError(unanswered());
        }
        throw new DesktopError(`the desktop has no Screenshot portal (${errorMessage(error)})`);
    }
    // 1 is a cancel; 2 is a refusal the permission store keeps ("Allow Applications to Take Screenshots?" answered Deny),
    // or a desktop whose portal could not take one.
    if (answer.code === 1) {
        throw new DesktopError("the person cancelled the desktop's screenshot");
    }
    if (answer.code !== 0) {
        throw new DesktopError(
            "the desktop's Screenshot portal refused: the person may have answered Deny to \"Allow Applications to Take Screenshots?\", which the desktop remembers until they clear it (`gdbus call --session --dest org.freedesktop.impl.portal.PermissionStore --object-path /org/freedesktop/impl/portal/PermissionStore --method org.freedesktop.impl.portal.PermissionStore.Delete screenshot screenshot`, after which it asks again). Ask them in chat",
        );
    }
    const uri = answer.results.get("uri");
    if (!isText(uri) || !uri.startsWith("file://")) {
        throw new DesktopError("the desktop's Screenshot portal answered without a file");
    }
    const path = fileURLToPath(uri);
    try {
        return await readFile(path);
    } finally {
        // the image is already read or its read already failed; an undeleted copy is the person's to tidy
        await rm(path, { force: true }).catch(() => undefined);
    }
};

// Cached unref'd session bus per bus path so consecutive screenshots skip socket connect, SASL EXTERNAL auth and Hello.
const buses = new Map<string, Promise<DBusConnection>>();

const sharedBus = async (env: NodeJS.ProcessEnv): Promise<DBusConnection> => {
    const key = sessionBusPath(env);
    if (key === undefined) {
        return await openSessionBus(env);
    }
    const existing = buses.get(key);
    if (existing !== undefined) {
        const bus = await existing.catch(() => undefined);
        if (bus !== undefined && !bus.closed) {
            return bus;
        }
        if (buses.get(key) === existing) {
            buses.delete(key);
        }
    }
    const opened = openSessionBus(env)
        .then((bus) => {
            bus.onClose(() => {
                if (buses.get(key) === opened) {
                    buses.delete(key);
                }
            });
            return bus;
        })
        .catch((error) => {
            if (buses.get(key) === opened) {
                buses.delete(key);
            }
            throw error;
        });
    buses.set(key, opened);
    return await opened;
};

export const closeScreenshotPortals = (): void => {
    const open = [...buses.values()];
    buses.clear();
    for (const pending of open) {
        void pending.then((bus) => bus.close()).catch(() => undefined);
    }
};

// One screenshot through the session bus `env` names, reusing the cached unref'd connection when open.
export const screenshotThroughPortal = async (env: NodeJS.ProcessEnv): Promise<Buffer> => {
    let bus: DBusConnection;
    try {
        bus = await sharedBus(env);
    } catch (error) {
        throw new DesktopError(`no session bus to ask the desktop's Screenshot portal on (${errorMessage(error)})`);
    }
    return await portalScreenshot(bus);
};
