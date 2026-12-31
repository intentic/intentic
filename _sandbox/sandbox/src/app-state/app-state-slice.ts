import { join } from "node:path";
import type { CompositionCore } from "../composition.js";
import { defineSlice } from "../seams/slice.js";
import { claimHolderNow } from "../system/boot/container-owner.js";
import { homeDir } from "../system/home-dir.js";
import { appStateRoots } from "./app-state-roots.js";
import { type AppState, createAppState } from "./app-state.js";

export interface AppStateSlice {
    // Snapshots of the apps' state (browser profiles, app settings and data) before agent turns, and their restore.
    readonly appState: AppState;
}

export const appStateSlice = defineSlice<AppStateSlice>({
    build: ({ config, logger, workspace }: Pick<CompositionCore, "config" | "logger" | "workspace">) => ({
        appState: createAppState({
            store: join(config.historyRoot, "app-state"),
            specs: appStateRoots({ workspaceRoot: workspace.root, home: homeDir() }),
            logger,
            // The claim names the daemon that owns the container (system/boot/container-owner.ts); read on each ask, since
            // it is written after the services are built.
            notOwner: async () => {
                const holder = await claimHolderNow(homeDir());
                return holder?.pid === process.pid
                    ? undefined
                    : `app-state snapshots belong to the daemon that owns this container${holder === undefined ? "" : ` (pid ${holder.pid})`}; this one runs as a guest`;
            },
        }),
    }),
});
