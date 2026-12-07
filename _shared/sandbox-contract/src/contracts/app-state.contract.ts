import { procedure } from "../protocol/route-meta.js";
import {
    AppStateListSchema,
    AppStateRestoreInputSchema,
    AppStateRestoreResultSchema,
    AppStateTakeInputSchema,
    AppStateTakeResultSchema,
} from "../schemas/app-state.js";

// The agent's `app-state` CLI and the editor call the same routes, so an agent undoing its own mistake and the owner
// rolling one back go through one implementation (the daemon's app-state/).
const appStateRoute = procedure.meta({ agent: true });

export const appStateContract = {
    list: appStateRoute
        .route({
            method: "GET",
            path: "/app-state/snapshots",
            summary: "App-state snapshots",
            description:
                "Every kept snapshot of the sandbox's app state (browser profiles, app settings and data), newest first, with what each holds and the disk they use together.",
        })
        .output(AppStateListSchema),
    take: appStateRoute
        .route({
            method: "POST",
            path: "/app-state/snapshots",
            summary: "Take an app-state snapshot",
            description:
                "Snapshots the app state now. When nothing changed since the newest snapshot it is returned instead of a copy of it. One is taken before every agent turn without asking.",
        })
        .input(AppStateTakeInputSchema)
        .output(AppStateTakeResultSchema),
    restore: appStateRoute
        .route({
            method: "POST",
            path: "/app-state/snapshots/{id}/restore",
            summary: "Restore app state from a snapshot",
            description:
                "Puts the app state back as the snapshot holds it, after snapshotting the state it replaces. Refused while any process has a file open under a root it would rewrite: close the browser or app first. A dry run says what would change.",
        })
        .input(AppStateRestoreInputSchema)
        .output(AppStateRestoreResultSchema),
};
