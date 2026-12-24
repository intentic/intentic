import type { SandboxShapeFields } from "@intentic/sandbox-contract/schemas/devices";
import { fleetFrom } from "./sandboxes.js";
import { liveNow } from "./shape-now.js";

// The machine agent says "nothing was restarted" exactly when ic applies the change live: only the memory, the CPUs or the
// swap differ from what runs, once the fields are laid over what is saved for the next restart.

const FULL = { memoryGib: 18, cpus: null, privileged: false, gpu: false, swapGib: null };
const { swapGib: _unreported, ...NO_SWAP } = FULL;

// One row as `ic sandbox list --json` prints it, read the way the agent reads every listing. `runs` is the shape the
// container runs with, `saved` the one saved for its next restart.
interface Row {
    readonly running?: boolean;
    readonly runs?: object;
    readonly saved?: object;
}
const live = (fields: SandboxShapeFields, { running = true, runs = FULL, saved }: Row): boolean => {
    const resources = { privileged: false, gpu: false, hostRuntime: [], overlayRuntime: [], shape: runs, ...(saved === undefined ? {} : { desired: saved }) };
    const [read] = fleetFrom(JSON.stringify([{ slug: "work", container: "intentic-sandbox-work", running, image: "img:1", resources }]));
    if (read === undefined) {
        throw new Error("the listing did not read");
    }
    return liveNow(read, fields);
};

test.each<[string, SandboxShapeFields, boolean, Row]>([
    ["the swap alone", { swapGib: 4 }, true, {}],
    ["every number in a whole shape", { ...FULL, memoryGib: 24, cpus: 8, swapGib: 4 }, true, {}],
    ["back to the default memory", { memoryGib: null }, true, {}],
    ["nothing changed", { swapGib: null }, false, {}],
    ["a switch beside a number", { memoryGib: 20, gpu: true }, false, {}],
    ["a stopped sandbox, which is started onto it", { swapGib: 4 }, false, { running: false }],
    ["a switch saved for the next restart, which any restart carries", { swapGib: 4 }, false, { saved: { ...FULL, gpu: true } }],
    ["a memory saved for the next restart, which goes live too", { swapGib: 4 }, true, { saved: { ...FULL, memoryGib: 20 } }],
    ["an ic older than the swap, which restarts for any change", { swapGib: 4 }, false, { runs: NO_SWAP }],
])("%s: %j is live: %p", (_what, fields, expected, row) => {
    expect(live(fields, row)).toBe(expected);
});
