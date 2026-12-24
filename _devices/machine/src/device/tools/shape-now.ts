import type { DeviceSandbox, SandboxShapeFields } from "@intentic/sandbox-contract/schemas/devices";

// Whether `fields`, applied now, change only numbers a running sandbox takes at once: its memory cap, its CPUs or its swap,
// with privileged and the GPU as they run (the swap alone since 2026-11-05, memory and CPUs since 2026-12-09). `ic sandbox
// shape` then changes them in the running sandbox (`docker update`, and the sandbox's own swap bound) instead of
// restarting it, so the answer says no restart happened. The same arithmetic as ic's (its sandbox/desired.blood `set` and
// shape.rs `change_to`): the fields laid over the shape saved for the next restart, else over what runs, compared with
// what runs; nothing changed at all is the restart `now` has always been. False for a report without the swap (an ic
// older than live changes), which ic's own older self would have restarted for. Pure.
export const liveNow = (box: DeviceSandbox, fields: SandboxShapeFields): boolean => {
    const running = box.resources?.shape;
    if (!box.running || running?.swapGib === undefined) {
        return false;
    }
    const base = box.resources?.desired ?? running;
    const target = { ...base, ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) };
    const switchesKept = (["privileged", "gpu"] as const).every((field) => target[field] === running[field]);
    const numbersMoved = (["memoryGib", "cpus", "swapGib"] as const).some((field) => (target[field] ?? null) !== (running[field] ?? null));
    return switchesKept && numbersMoved;
};

// ic's own words when a change it would have made live is restarted onto instead (a memory cap below what the sandbox
// uses now, docker refusing the update, a sandbox that would not take the new swap): its sandbox/desired.blood says
// "…, so it is restarted onto it instead". Pure.
export const restartedInstead = (output: string): boolean => output.includes("restarted onto it instead");
