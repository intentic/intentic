import { aroundIcRun, icRunChanges, sharedReading } from "./ic-readings.js";

// Sharing, holding and never holding a failure are cachedAsync's (@intentic/base); here is what drops a held answer.

const counting = (options: Omit<Parameters<typeof sharedReading>[1], "heldMs"> = {}) => {
    let count = 0;
    return sharedReading(async () => (count += 1), { heldMs: 60_000, ...options });
};

test("a stamp that moved is a different reading", async () => {
    let stamp = "a";
    const reading = counting({ stamp: async () => stamp });
    expect([await reading.get(), await reading.get()]).toEqual([1, 1]);
    stamp = "b";
    expect(await reading.get()).toBe(2);
});

test("this agent's own changing ic run drops what is held as it starts and as it ends, however it ends; a read-only one does not", async () => {
    const reading = counting();
    expect(await reading.get()).toBe(1);
    expect(await aroundIcRun(["sandbox", "stop", "work"], async () => await reading.get())).toBe(2);
    expect(await reading.get()).toBe(3);
    const failing = async (): Promise<void> => {
        await reading.get();
        throw new Error("start failed");
    };
    await expect(aroundIcRun(["sandbox", "start", "work"], failing)).rejects.toThrow("start failed");
    expect(await reading.get()).toBe(5);
    await aroundIcRun(["sandbox", "logs", "work"], async () => undefined);
    expect(await reading.get()).toBe(5);
});

test("a reading in flight when an own action starts is handed to its callers but not held", async () => {
    const landing: (() => void)[] = [];
    let count = 0;
    const reading = sharedReading(
        async () => {
            const mine = (count += 1);
            await new Promise<void>((resolve) => landing.push(resolve));
            return mine;
        },
        { heldMs: 60_000 },
    );
    const early = reading.get();
    await Promise.resolve();
    await aroundIcRun(["sandbox", "sleep", "work"], async () => undefined);
    const after = reading.get();
    await Promise.resolve();
    for (const land of landing) {
        land();
    }
    expect([await early, await after]).toEqual([1, 2]);
});

// The disk's own per-minute read must not drop the listing, and its act forms must.
test.each([
    [["sandbox", "stop", "work"], true],
    [["sandbox", "a-verb-of-a-newer-ic"], true],
    [["engine", "disk", "--json", "--relieve"], true],
    [["engine", "disk", "--consumers", "--kept", "--relieve"], true],
    [["engine", "disk", "--json"], false],
    [["engine", "disk", "--json", "--consumers", "--kept"], false],
    [["sandbox", "doctor", "work", "--json"], false],
    [["os", "telemetry", "show", "--since", "0", "--json"], false],
    [["os", "telemetry", "set", "send"], true],
])("`ic %j` changes what a reading holds: %p", (args, changes) => {
    expect(icRunChanges(args)).toBe(changes);
});
