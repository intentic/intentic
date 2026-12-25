import type { EngineState } from "./engine-store.js";
import { checks } from "./invariant.js";

/* The pointer and the directory are two records of one fact. */

const run = async (state: EngineState, disk: readonly string[]): Promise<void> => {
    const [check] = checks({ engineState: async (id) => (id === "claude" ? state : { quarantined: [] }), installedVersions: async () => [...disk] });
    await check?.run({
        moment: "sweep",
        fail: (message) => {
            throw new Error(message);
        },
    });
};

test("a pointer onto a version gone from disk, or onto one that is quarantined, is named; a sound one is not", async () => {
    await expect(run({ active: "2.1.0", quarantined: [] }, ["2.1.0", "2.0.9"])).resolves.toBeUndefined();
    await expect(run({ active: "2.1.0", quarantined: [] }, ["2.0.9"])).rejects.toThrow("not on disk (claude 2.1.0)");
    const refused = [{ version: "2.1.0", reason: "would not launch", at: "2026-09-01T00:00:00Z" }];
    await expect(run({ active: "2.1.0", quarantined: refused }, ["2.1.0"])).rejects.toThrow("also quarantined (claude 2.1.0)");
});
