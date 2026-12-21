import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { SCREEN_SOCKET } from "./on-screen.js";
import { type ScreenAppsPlace, screenDataDirs } from "./screen-apps.js";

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
            // allow(silent-catch): a sandbox without the browser pack has no Chromium of its own to offer
            return undefined;
        }
    },
    path: process.env["PATH"] ?? "",
});
