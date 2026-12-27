import { unstubbed } from "@intentic/testing";
import type { CopiesSlice } from "./copies-slice.js";

// Copying between sandboxes as route suites stand it up (harness/route-services.testing.ts): nothing is being copied and
// nobody may copy from here. A suite about copies composes the engine itself (engine/engine.testing.ts). Not part of the build.

export const copiesSliceFake = () =>
    ({
        copies: unstubbed<CopiesSlice["copies"]>("copies", {
            state: async () => ({ jobs: [], offers: [] }),
            door: unstubbed<CopiesSlice["copies"]["door"]>("copies.door", {}),
            resume: async () => undefined,
            stop: async () => undefined,
        }),
    }) satisfies Partial<CopiesSlice>;
