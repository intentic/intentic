import type { OwedFinding } from "./findings-night.js";
import { memoryNight } from "./findings-slice.testing.js";

// What was found through the day, held for one moment at night. The clock is the suite's.

const HOUR = 60 * 60_000;
const NOON = Date.parse("2026-12-30T12:00:00Z");
const TWO = Date.parse("2026-12-31T02:00:00Z");

const finding = (id: string, over: Partial<OwedFinding> = {}): OwedFinding => ({ id, since: NOON, title: `Finding ${id}`, source: { extension: "intentic.forge-inbox" }, ...over });

const setup = async () => {
    const clock = { now: NOON };
    let opened = 0;
    const night = memoryNight({ now: () => clock.now });
    night.onOpen(() => (opened += 1));
    await night.pass();
    const admitted = async (...owed: OwedFinding[]) => (await night.admit(owed)).map(({ id }) => id);
    return { night, clock, admitted, opens: () => opened };
};

test("what was found waits for the night, and what is urgent does not", async () => {
    const { night, clock, admitted, opens } = await setup();
    expect(await admitted(finding("a"), finding("b", { urgent: true }))).toEqual(["b"]);
    expect(await night.view()).toEqual({
        start: { kind: "nightly", at: "02:00" },
        nextAt: TWO,
        waiting: [{ id: "a", title: "Finding a", since: NOON, source: "intentic.forge-inbox", left: false }],
    });
    expect(await night.nextAt()).toBe(TWO);
    await night.pass();
    expect(opens()).toBe(0);

    clock.now = TWO;
    await night.pass();
    expect(opens()).toBe(1);
    // A few start at a time, and what is found in the night joins it.
    clock.now = TWO + 3 * HOUR;
    expect(await admitted(finding("a"), finding("c"))).toEqual(["a", "c"]);
    expect((await night.view()).waiting).toEqual([]);
    clock.now = TWO + 7 * HOUR;
    expect(await admitted(finding("d"))).toEqual([]);
    expect((await night.view()).nextAt).toBe(TWO + 24 * HOUR);
});

test("a night slept through starts late, once", async () => {
    const { night, clock, admitted, opens } = await setup();
    await admitted(finding("a"));
    clock.now = TWO + 55 * HOUR;
    await night.pass();
    await night.pass();
    expect(opens()).toBe(1);
    expect(await admitted(finding("a"))).toEqual(["a"]);
});

test("one left out starts neither at night nor early, until it is taken back in", async () => {
    const { night, clock, admitted } = await setup();
    await admitted(finding("a"), finding("b"));
    expect((await night.leave("a", true)).waiting).toMatchObject([{ id: "a", left: true }, { id: "b", left: false }]);
    // Started early, the rest is on its way until the next look at what is owed lets it through.
    expect((await night.startNow()).nextAt).toBe(NOON);
    expect(await admitted(finding("a"), finding("b"), finding("c"))).toEqual(["b"]);
    clock.now = TWO;
    await night.pass();
    expect(await admitted(finding("a"), finding("c"))).toEqual(["c"]);
    // Nothing but what was left out waits, so no computer is woken for the next night.
    expect(await night.nextAt()).toBeUndefined();
    await night.leave("a", false);
    expect(await admitted(finding("a"))).toEqual(["a"]);
});

test("the owner moves the hour, or has each start as it is found", async () => {
    const { night, clock, admitted, opens } = await setup();
    await admitted(finding("a"));
    expect((await night.time({ kind: "nightly", at: "13:00" })).nextAt).toBe(NOON + HOUR);
    clock.now = NOON + HOUR;
    await night.pass();
    expect(opens()).toBe(1);
    expect(await night.time({ kind: "at-once" })).toMatchObject({ start: { kind: "at-once" } });
    expect(opens()).toBe(2);
    expect(await admitted(finding("a"), finding("b"))).toEqual(["a", "b"]);
    expect((await night.view()).nextAt).toBeUndefined();
});
