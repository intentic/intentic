import type { IntenticOsPartUsage, IntenticOsUsageStep } from "@intentic/sandbox-contract/schemas/intentic-os-usage";

// A step of a small computer for the tests of this folder: two processors, 8000 bytes of memory, a hundred seconds long and
// measured all of it, half of one processor busy. A test says what is different.

export const part = (name: string, fields: Partial<IntenticOsPartUsage> = {}): IntenticOsPartUsage => ({ part: name, cpuMs: 0, memory: 0, ...fields });

const MACHINE: IntenticOsUsageStep[`machine`] = {
    processors: 2,
    cpuMs: 50_000,
    memory: 4_000,
    memoryTotal: 8_000,
    read: 0,
    written: 0,
    received: 0,
    sent: 0,
    waited: { cpuMs: 0, memoryMs: 0, diskMs: 0 },
    wakes: 0,
    cards: [],
};

export const step = (
    parts: readonly IntenticOsPartUsage[],
    machine: Partial<IntenticOsUsageStep[`machine`]> = {},
    fields: Partial<Omit<IntenticOsUsageStep, `machine` | `parts`>> = {},
): IntenticOsUsageStep => ({
    at: 0,
    until: 100_000,
    seconds: 100,
    asleepSeconds: 0,
    ...fields,
    machine: { ...MACHINE, ...machine },
    parts: [...parts],
});
