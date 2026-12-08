import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { systemContract } from "@intentic/sandbox-contract/contracts/system.contract";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { SCREEN_SOCKET } from "./on-screen.js";
import { launchScreenApp, listScreenApps, ScreenAppRefusal, type ScreenAppsPlace, screenDataDirs } from "./screen-apps.js";

// `system.screenApps` and `system.launchScreenApp`, merged into the system routes: what Intentic OS's launcher lists from
// this sandbox and starts on the owner's screen (screen-apps.ts).

const ERROR_CODE = {
    cannotDraw: "PRECONDITION_FAILED",
    unknown: "NOT_FOUND",
    notBrowser: "BAD_REQUEST",
    failed: "BAD_GATEWAY",
} as const satisfies Record<ScreenAppRefusal["kind"], string>;

/** This sandbox's own place: its screen socket, its data directories, `bin/on-screen`, Playwright's Chromium. */
const sandboxScreenApps = (): ScreenAppsPlace => ({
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

export const createScreenAppsRoutes = (place: () => ScreenAppsPlace = sandboxScreenApps) => {
    const i = implement(systemContract).$context<OrpcContext>();
    return {
        screenApps: i.screenApps.handler(() => listScreenApps(place())),
        launchScreenApp: i.launchScreenApp.handler(async ({ input }) => {
            try {
                await launchScreenApp(place(), input.id, input.url);
            } catch (error) {
                if (error instanceof ScreenAppRefusal) {
                    throw new ORPCError(ERROR_CODE[error.kind], { message: error.message });
                }
                throw error;
            }
            return { ok: true } as const;
        }),
    };
};
