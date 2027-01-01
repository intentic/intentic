import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { SCREEN_SOCKET } from "./on-screen.js";
import { type ScreenAppsPlace, screenDataDirs } from "./screen-apps.js";

// Debian installs games here even when a desktop entry starts them by name. Root's PATH omits this directory.
// Keep it last, and use the same path for TryExec, process lookup and both ways of opening a window.
export const desktopAppPath = (path = process.env["PATH"] ?? ""): string =>
    path.split(":").includes("/usr/games") ? path : path === "" ? "/usr/games" : `${path}:/usr/games`;

/** This sandbox's own place: its screen socket, its data directories, `bin/on-screen`, Playwright's Chromium. Read by the
 * launcher's routes (screen-apps.routes.ts) and by the Apps view's Linux apps (native-apps/sources/debian-source.ts). */
export const sandboxScreenApps = (): ScreenAppsPlace => ({
    socket: SCREEN_SOCKET,
    dataDirs: screenDataDirs(),
    onScreen: join(packageRoot(import.meta.url), "bin", "on-screen"),
    ownBrowser: async () => {
        try {
            return (await import("playwright")).chromium.executablePath();
        } catch {
            // a sandbox without the browser pack has no Chromium of its own to offer
            return undefined;
        }
    },
    path: desktopAppPath(),
});
