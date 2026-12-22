import { join } from "node:path";
import { workspacePaths } from "../workspace/workspace.js";
import type { CompositionCore } from "../composition.js";
import { defineSlice } from "../seams/slice.js";
import { createWorkspaceHistory, type WorkspaceHistory } from "./history.js";

export interface HistorySlice {
    // Daemon-owned workspace snapshots on /history, outside agent reach: captured per turn and on an interval.
    readonly history: WorkspaceHistory & {
        readonly checkpointIn: (dir: string, checkout: string, label: string) => Promise<void>;
    };
}

export const historySlice = defineSlice<HistorySlice>({
    build: ({ config, workspace, logger }: Pick<CompositionCore, "config" | "workspace" | "logger">) => {
        // One history a checkout while snapshots of it run, so two of them queue on its lock: conversations and their
        // checkouts come and go for as long as the daemon runs.
        const checkouts = new Map<string, { readonly history: WorkspaceHistory; running: number }>();
        return {
            history: {
                ...createWorkspaceHistory({ workspace, historyRoot: config.historyRoot, logger }),
                checkpointIn: async (dir, checkout, label) => {
                    const key = JSON.stringify([checkout, dir]);
                    const held = checkouts.get(key) ?? {
                        history: createWorkspaceHistory({
                            workspace: workspacePaths(dir),
                            historyRoot: join(config.historyRoot, "checkout-history", encodeURIComponent(checkout), encodeURIComponent(dir)),
                            logger,
                        }),
                        running: 0,
                    };
                    checkouts.set(key, held);
                    held.running += 1;
                    try {
                        await held.history.snapshot("user", label);
                    } finally {
                        held.running -= 1;
                        if (held.running === 0) {
                            checkouts.delete(key);
                        }
                    }
                },
            },
        };
    },
    stop: ({ history }) => history.stop(),
});
