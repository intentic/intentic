import { systemContract } from "@intentic/sandbox-contract/contracts/system.contract";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { opt } from "../opt.js";
import { launchScreenApp, listScreenApps, ScreenAppRefusal, type ScreenAppsPlace } from "./screen-apps.js";
import { sandboxScreenApps } from "./screen-apps-place.js";

// `system.screenApps` and `system.launchScreenApp`, merged into the system routes: what Intentic OS's launcher lists from
// this sandbox and starts on the owner's screen (screen-apps.ts).

const ERROR_CODE = {
    cannotDraw: "PRECONDITION_FAILED",
    unknown: "NOT_FOUND",
    notBrowser: "BAD_REQUEST",
    failed: "BAD_GATEWAY",
} as const satisfies Record<ScreenAppRefusal["kind"], string>;

export const createScreenAppsRoutes = (place: () => ScreenAppsPlace = sandboxScreenApps) => {
    const i = implement(systemContract).$context<OrpcContext>();
    return {
        screenApps: i.screenApps.handler(() => listScreenApps(place())),
        launchScreenApp: i.launchScreenApp.handler(async ({ input }) => {
            try {
                await launchScreenApp(place(), input.id, opt("url", input.url));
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
