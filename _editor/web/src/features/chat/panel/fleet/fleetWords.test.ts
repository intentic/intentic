import type { MemoryReclaimResult } from "@intentic/sandbox-contract/schemas/metrics";
import type { MachineHost, MachineLoad } from "@intentic/sandbox-contract/schemas/offload";
import type { UnfitRunner } from "./fleetPlacement";
import { movedLine, noRoomForThisLine, offersReclaim, reclaimWords, statusLine, staysLine, suggestLine } from "./fleetWords";

const MB = 1024;
// The reading that started this (2026-11-26): 31.4 GiB, Windows at 4.2 GB available, its 3.1 GB line kept back, the VM
// holding 16.6 GB of which 3.5 GB is stranded inside it, and the sandbox itself with 10.5 GB to spare. The line said
// "only 1.9 GB of memory free", a figure its owner could find nowhere.
const HOST: MachineHost = {
    name: `rog`,
    availableMb: 4.2 * MB,
    totalMb: 31.4 * MB,
    reserveMb: 3.1 * MB,
    vmMb: 16.6 * MB,
    vmUnusedMb: 3.5 * MB,
    ownFreeMb: 10.5 * MB,
    binding: true,
};
const load = (over: Partial<MachineLoad> = {}): MachineLoad => ({
    standing: `busy`,
    strain: [`memory`],
    cpus: 16,
    load: 0.2,
    memoryFreeMb: 1.1 * MB,
    memoryLimitMb: 31 * MB,
    diskFreeMb: 200 * MB,
    agents: 2,
    slots: 8,
    headroom: 0.1,
    ...over,
});

// Whose memory is short decides whose figure is named: one the reader can check, never a figure of the other side's.
it.each<[string, Partial<MachineLoad>, string[]]>([
    [`the computer is`, { host: HOST }, [`rog low on memory · 4.2 GB free`]],
    [`the VM's stranded part stays in the hover`, { host: { ...HOST, vmUnusedMb: 40 } }, [`rog low on memory · 4.2 GB free`]],
    [`the agent read nothing of the VM`, { host: { ...HOST, vmMb: undefined, vmUnusedMb: undefined } }, [`rog low on memory · 4.2 GB free`]],
    [`something else is shorter`, { host: HOST, strain: [`agents`, `memory`], agents: 8 }, [`Busy · 8 agents running · 4.2 GB RAM free in Windows`]],
    [`the CPUs are busy`, { host: HOST, strain: [`cpu`, `memory`] }, [`Busy · high CPU · 4.2 GB RAM free in Windows`]],
    [`the CPUs are full`, { host: HOST, standing: `full`, strain: [`cpu`, `memory`], load: 1.8 }, [`Busy · CPU full · 4.2 GB RAM free in Windows`]],
    [`the sandbox's own budget is`, { host: { ...HOST, availableMb: 20 * MB, binding: false } }, [`1.1 GB RAM free in this sandbox`]],
    [`the host says nothing of its memory`, {}, [`1.1 GB RAM free`]],
    [
        `the disk is refused, whatever is free on it`,
        { strain: [`disk`], diskRefusal: `C: is under the 95 GB it keeps.` },
        [`Busy · C: is under the 95 GB it keeps`],
    ],
])(`names what is short where %s`, (_name, over, said) => {
    for (const part of said) {
        expect(statusLine(load(over))).toContain(part);
    }
});

it(`keeps the offer and automatic move to one short line`, () => {
    expect(suggestLine(load({ host: HOST }))).toBe(`rog low on memory · 4.2 GB free`);
    expect(movedLine(load({ host: HOST }), `omen`)).toBe(`Starting on omen · rog low on memory · 4.2 GB free`);
});

const OMEN: UnfitRunner = { runner: `omen`, name: `omen`, unfit: `outdated`, agents: 0 };
// 2026-12-27: Codex read "This model only runs here" while omen, a release behind, was all that kept it here.
it.each<[Partial<UnfitRunner>, string]>([
    [{ unfit: `credentials` }, `This sign-in only works here`],
    [{ unfit: `outdated` }, `omen needs an update for this model`],
    [{ unfit: `outdated`, agents: 2 }, `omen updates for this model once it's idle`],
    [{ unfit: `privacy` }, `Privacy keeps this session here`],
    [{ unfit: `areas` }, `omen can’t isolate this folder`],
])(`keeps an unavailable placement to one short line: %o`, (over, why) => {
    expect(noRoomForThisLine({ ...OMEN, ...over })).toBe(`Busy · ${why}`);
    expect(staysLine({ ...OMEN, ...over })).toBe(`Starts here · ${why}`);
});

it(`offers to free memory only where the computer is what is short and the daemon says a press would`, () => {
    expect(offersReclaim({ here: load({ host: HOST }), reclaim: true })).toBe(true);
    // An older daemon says nothing of it.
    for (const advice of [
        { here: load({ host: HOST }), reclaim: false },
        { here: load({ host: HOST }) },
        { here: load({ host: { ...HOST, binding: false } }), reclaim: true },
        { here: load(), reclaim: true },
        { here: load({ host: HOST, strain: [`cpu` as const] }), reclaim: true },
        // A daemon older than 2026-12-28 offers it while this sandbox stalls, and refuses the press.
        { here: load({ host: HOST, strain: [`memory` as const, `memory-stall` as const] }), reclaim: true },
    ]) {
        expect(offersReclaim(advice)).toBe(false);
    }
});

const GB = 1024 ** 3;
const freed = (given: number, before: number, after?: number): MemoryReclaimResult => ({
    outcome: `reclaimed`,
    givenBytes: Math.round(given * GB),
    host: { name: `rog`, beforeBytes: Math.round(before * GB), ...(after === undefined ? {} : { afterBytes: Math.round(after * GB) }) },
});
// A move inside Windows' own noise is no gain, and one the sandbox gave nothing toward is not its doing.
it.each<[string, MemoryReclaimResult, string]>([
    [`a gain`, freed(1.5, 4.2, 5.4), `Windows gained 1.2 GB · 5.4 GB free`],
    [`a loss`, freed(1, 4.2, 4.15), `Nothing gained · WSL kept 1.0 GB`],
    [`noise`, freed(1, 4.2, 4.25), `Nothing gained · WSL kept 1.0 GB`],
    [`nothing given`, freed(0, 4.2, 6), `Nothing to free in this sandbox`],
    [`a refusal`, { outcome: `refused`, why: `stalling` }, `Nothing to free in this sandbox`],
    [`a computer that stopped answering`, freed(1, 4.2), `no reading from rog`],
])(`says what a press came to: %s`, (_name, result, said) => {
    expect(reclaimWords(result)).toContain(said);
});
