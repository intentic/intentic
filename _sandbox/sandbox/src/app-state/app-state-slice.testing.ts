import { unstubbed } from "@intentic/testing";
import type { AppStateSlice } from "./app-state-slice.js";

// A sandbox whose app state every turn snapshots without a disk: the turn's wait resolves at once. A suite about the
// snapshots builds the real one over a directory of its own (app-state.integration.test.ts).
export const appStateSliceFake = (): AppStateSlice => ({
    appState: unstubbed<AppStateSlice["appState"]>("appState", { beforeTurn: async () => {} }),
});
