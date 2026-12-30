import { UTC } from "@intentic/sandbox-contract/time/zone";
import type { JsonFile } from "../../store/json-file.js";
import { createFindingsNight, type FindingsNight, type FindingsNightDeps, type FindingsNightState } from "./findings-night.js";
import type { FindingsSlice } from "./findings-slice.js";

// The night's findings as suites stand them up: the real rules over a file kept in memory. Not part of the build.

export const memoryNight = (over: Partial<FindingsNightDeps> = {}, initial: Partial<FindingsNightState> = {}): FindingsNight => {
    let state: FindingsNightState = { start: { kind: "nightly", at: "02:00" }, startAt: 0, left: [], ...initial };
    const file: JsonFile<FindingsNightState> = {
        read: async () => state,
        state: async () => ({ value: state, unreadable: false }),
        update: async (change) => (state = change(state)),
    };
    return createFindingsNight({ file, zone: async () => UTC, changed: () => {}, failed: () => {}, ...over });
};

/** One that holds nothing back, for a suite about something else. */
export const everyFindingAtOnce = (): FindingsNight => memoryNight({}, { start: { kind: "at-once" } });

export const findingsSliceFake = (): FindingsSlice => ({ findings: memoryNight() });
