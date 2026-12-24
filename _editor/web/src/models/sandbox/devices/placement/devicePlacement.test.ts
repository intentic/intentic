import type { Device, DeviceSandbox } from "@intentic/sandbox-contract/schemas/devices";
import type { DeviceFacts } from "@intentic/sandbox-contract/schemas/hosts";
import { board, box, column, computer, facts, GIB, NOW } from "../../../../testing/machines";
import { moveVerdict, powerHabit, seatOf, takes } from "./devicePlacement";

// The placement board's rules, read without mounting it: which computers are columns, what each holds, and the one
// question every column answers while a card is dragged.

const sleepy = { at: NOW, utcOffsetMinutes: 0, findings: [{ id: `sleep-idle`, power: `ac` as const, afterSeconds: 3600, fixable: true, text: `Sleeps after an hour.` }] };

// which computers are columns

test(`keeps runners off the cards but counts their memory`, () => {
    const runner = box(`runner-b`, { runnerOf: { url: `https://x`, name: null }, usage: { memoryBytes: 4 * GIB } });
    const placement = board([computer(`b`, { sandboxes: [box(`app`), runner] })]);
    expect(column(placement, `b`).sandboxes.map((entry) => entry.slug)).toEqual([`app`]);
    expect(column(placement, `b`).runners).toBe(1);
    expect(column(placement, `b`).memory).toEqual({ totalBytes: 32 * GIB, usedBytes: 6 * GIB });
});

test(`counts a running sandbox by its reading, else its share, and a stopped one as nothing`, () => {
    const placement = board([
        computer(`b`, {
            sandboxes: [
                box(`read`),
                box(`shared`, { usage: undefined, resources: { memoryBytes: 8 * GIB, privileged: false, gpu: false, hostRuntime: [], overlayRuntime: [] } }),
                box(`stopped`, { running: false }),
            ],
        }),
    ]);
    const cards = column(placement, `b`).sandboxes;
    expect(cards.map((entry) => [entry.slug, entry.memoryBytes, entry.memoryMeasured])).toEqual([
        [`read`, 2 * GIB, true],
        [`shared`, 8 * GIB, false],
        [`stopped`, 0, false],
    ]);
    expect(column(placement, `b`).memory?.usedBytes).toBe(10 * GIB);
});

test(`reads a computer that sleeps on mains power as sleeping, and one that sleeps only on battery as always on`, () => {
    expect(powerHabit(sleepy)).toBe(`sleeps`);
    expect(powerHabit({ at: NOW, utcOffsetMinutes: 0, findings: [{ ...sleepy.findings[0]!, power: `dc` }] })).toBe(`always-on`);
    expect(powerHabit(undefined)).toBeUndefined();
});

test(`keeps only the copies a computer still holds`, () => {
    const placement = board([
        computer(`b`, {
            movedAway: [
                { slug: `kept`, movedAt: NOW - 1000, keepUntil: NOW + 1000 },
                { slug: `gone`, movedAt: NOW - 9000, keepUntil: NOW - 1 },
            ],
        }),
    ]);
    expect(column(placement, `b`).movedAway.map((copy) => copy.slug)).toEqual([`kept`]);
});

// whether it fits

const pair = (target: Partial<DeviceFacts>, sandbox: Partial<DeviceSandbox> = {}, targetDevice: Partial<Device> = {}) => {
    const placement = board([computer(`from`, { sandboxes: [box(`app`, sandbox)] }), computer(`to`, { facts: facts(target), ...targetDevice })]);
    const seat = seatOf(placement, `app`);
    if (seat === undefined) {
        throw new Error(`no seat`);
    }
    return { placement, ...seat, to: column(placement, `to`) };
};

test(`fits where there is room to spare`, () => {
    const { sandbox, column: from, to } = pair({});
    const verdict = moveVerdict(sandbox, from, to);
    expect(verdict.kind).toBe(`fits`);
    expect(verdict.tone).toBe(`success`);
    expect(verdict.words).toBe(`Fits`);
    expect(takes(verdict)).toBe(true);
});

test(`refuses a sandbox asking for a GPU on a computer that looked and has none`, () => {
    const gpu = { resources: { privileged: false, gpu: true, hostRuntime: [], overlayRuntime: [] } };
    const { sandbox, column: from, to } = pair({ gpus: [] }, gpu);
    const verdict = moveVerdict(sandbox, from, to);
    expect(verdict.why).toEqual({ kind: `gpu` });
    expect(verdict.words).toBe(`Can't · needs a GPU`);
    expect(takes(verdict)).toBe(false);
    // One that never said whether it has a GPU is a maybe, not a no.
    const unsaid = pair({ gpus: undefined }, gpu);
    expect(moveVerdict(unsaid.sandbox, unsaid.column, unsaid.to).why).toEqual({ kind: `unreported`, what: [`gpu`] });
});

test(`says how much memory is short`, () => {
    const { sandbox, column: from, to } = pair({ engine: { memoryBytes: 4 * GIB, cpus: 2 } }, { usage: { memoryBytes: 6 * GIB, diskBytes: GIB } });
    const verdict = moveVerdict(sandbox, from, to);
    expect(verdict.why).toEqual({ kind: `memory-short`, bytes: 2 * GIB });
    expect(verdict.words).toBe(`Can't · 2.0 GiB of memory short`);
});

test(`refuses a copy bigger than the free disk`, () => {
    const { sandbox, column: from, to } = pair({ disk: { path: `/`, freeBytes: 10 * GIB, totalBytes: 100 * GIB } }, { usage: { memoryBytes: GIB, diskBytes: 15 * GIB } });
    expect(moveVerdict(sandbox, from, to).why).toEqual({ kind: `disk-short`, bytes: 5 * GIB });
});

test(`calls a fit tight when what is left falls under a tenth of the computer`, () => {
    const { sandbox, column: from, to } = pair({ engine: { memoryBytes: 32 * GIB, cpus: 8 } }, { usage: { memoryBytes: 30 * GIB, diskBytes: GIB } });
    const verdict = moveVerdict(sandbox, from, to);
    expect(verdict.kind).toBe(`tight`);
    expect(verdict.why).toEqual({ kind: `memory-left`, bytes: 2 * GIB });
    expect(verdict.words).toBe(`Fits, tight · 2.0 GiB memory left`);
    expect(takes(verdict)).toBe(true);
});

test(`asks nothing of memory for a stopped sandbox`, () => {
    const { sandbox, column: from, to } = pair({ engine: { memoryBytes: 2 * GIB, cpus: 1 } }, { running: false, usage: { memoryBytes: 30 * GIB, diskBytes: GIB } });
    expect(moveVerdict(sandbox, from, to).kind).toBe(`fits`);
});

test(`asks no disk of a computer that still keeps the sandbox's copy`, () => {
    const { sandbox, column: from, to } = pair(
        { disk: { path: `/`, freeBytes: GIB, totalBytes: 100 * GIB } },
        {},
        { movedAway: [{ slug: `app`, movedAt: NOW - 1000, keepUntil: NOW + 1000 }] },
    );
    const verdict = moveVerdict(sandbox, from, to);
    expect(verdict.kind).toBe(`fits`);
    expect(verdict.base).toBe(true);
});

// the meters

// hints and the way back
