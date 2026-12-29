import { createDevicePolls, createDeviceRuns, type DeviceToolAnswer } from "../runs/device-runs.js";

// One read of a computer shared by everything that polls it (runs/device-runs.ts createDevicePolls), on a clock the
// test turns, and the list of runs that is read through it.

const HUNG = new Error("The operation timed out.");
const REFUSED = new Error("Run programs is switched off.");

// A computer whose every ask is answered by hand, in the order it was asked.
const polled = (over: { freshMs?: number; staleMs?: number } = {}) => {
    const clock = { at: 1_000 };
    const asks: PromiseWithResolvers<string>[] = [];
    const polls = createDevicePolls<string>({
        freshMs: 5_000,
        staleMs: 30_000,
        silent: (_device, error) => error === HUNG,
        now: () => clock.at,
        probeWaitMs: 5,
        ...over,
    });
    const read = (link?: object, device = "rog") =>
        polls.read(
            device,
            () => {
                const ask = Promise.withResolvers<string>();
                asks.push(ask);
                return ask.promise;
            },
            link,
        );
    // One ask from its start to its end.
    const settled = async (end: string | Error, link?: object): Promise<string | Error> => {
        const reading = read(link).catch((error: Error) => error);
        await Promise.resolve();
        const ask = asks.at(-1);
        if (end instanceof Error) {
            ask?.reject(end);
        } else {
            ask?.resolve(end);
        }
        const answer = await reading;
        // A poll given an older answer returns before the ask behind it is filed.
        await new Promise((resolve) => setImmediate(resolve));
        return answer;
    };
    // Left unanswered twice, which is what takes it as hung.
    const hang = async (): Promise<void> => {
        await settled(HUNG);
        await settled(HUNG);
    };
    return { asks, clock, forget: polls.forget, hang, read, settled };
};

test("polls asking at once share one ask, and its answer stands until it is no longer fresh", async () => {
    const { asks, clock, read } = polled();
    const both = [read(), read()];
    await Promise.resolve();
    asks[0]?.resolve("one");
    expect(await Promise.all(both)).toEqual(["one", "one"]);
    clock.at += 4_999;
    expect(await read()).toBe("one");
    expect(asks).toHaveLength(1);
});

test("computers are read apart", async () => {
    const { asks, read, settled } = polled();
    await settled("rog's");
    void read(undefined, "omen");
    await Promise.resolve();
    expect(asks).toHaveLength(2);
});

test("an answer past fresh is given at once while a newer one is read, and past stale the poll waits for it", async () => {
    const { asks, clock, read, settled } = polled();
    await settled("one");
    clock.at += 5_000;
    expect([await read(), await read()]).toEqual(["one", "one"]);
    expect(asks).toHaveLength(2);
    asks[1]?.resolve("two");
    await asks[1]?.promise;
    await Promise.resolve();
    expect(await read()).toBe("two");
    clock.at += 30_000;
    expect(await settled("three")).toBe("three");
});

test("without a stale window an answer past fresh is never given", async () => {
    const { clock, settled } = polled({ freshMs: 3_000, staleMs: 3_000 });
    await settled("one");
    clock.at += 3_000;
    expect(await settled("two")).toBe("two");
});

test("forgetting drops the answer, and the ask on its way answers its own pollers and nobody after", async () => {
    const { asks, forget, read, settled } = polled();
    await settled("one");
    forget("rog");
    const before = read();
    await Promise.resolve();
    forget("rog");
    const after = read();
    await Promise.resolve();
    expect(asks).toHaveLength(3);
    asks[2]?.resolve("after");
    expect(await after).toBe("after");
    asks[1]?.resolve("before");
    expect(await before).toBe("before");
    expect(await read()).toBe("after");
});

test("a computer silent twice fails at once with what was last said of it, and is asked again only every 15 s", async () => {
    const { asks, clock, hang, read } = polled();
    await hang();
    await expect(read()).rejects.toBe(HUNG);
    clock.at += 14_999;
    await expect(read()).rejects.toBe(HUNG);
    expect(asks).toHaveLength(2);
    clock.at += 1;
    await expect(Promise.all([read(), read()])).rejects.toBe(HUNG);
    expect(asks).toHaveLength(3);
    // that ask is still out: no second one joins it, however long it hangs.
    clock.at += 60_000;
    await expect(read()).rejects.toBe(HUNG);
    expect(asks).toHaveLength(3);
});

test("a silent computer's last answer is given while it is not too old, a probe that fails at once included", async () => {
    const { asks, clock, read, settled } = polled({ staleMs: 60_000 });
    await settled("one");
    clock.at += 5_000;
    expect([await settled(HUNG), await settled(HUNG)]).toEqual(["one", "one"]);
    expect(await read()).toBe("one");
    expect(asks).toHaveLength(3);
    clock.at += 15_000;
    expect(await settled(HUNG)).toBe("one");
    expect(asks).toHaveLength(4);
});

test("one silence is not a hang, and an answer between two starts the count again", async () => {
    const { asks, clock, settled } = polled();
    await settled(HUNG);
    await settled("back");
    clock.at += 30_000;
    await settled(HUNG);
    expect(await settled("still here")).toBe("still here");
    expect(asks).toHaveLength(4);
});

test("a computer that answers its probe is read as before from that poll on", async () => {
    const { asks, clock, hang, settled } = polled();
    await hang();
    clock.at += 15_000;
    expect(await settled("back")).toBe("back");
    clock.at += 30_000;
    expect(await settled("again")).toBe("again");
    expect(asks).toHaveLength(4);
});

test("a refusal is an answer: it reaches the poll and ends the silence", async () => {
    const { asks, clock, hang, settled } = polled();
    await hang();
    clock.at += 15_000;
    expect(await settled(REFUSED)).toBe(REFUSED);
    expect(await settled(REFUSED)).toBe(REFUSED);
    expect(asks).toHaveLength(4);
});

test.each(["a new connection", "somebody acting on it"])("%s asks a silent computer at once", async (what) => {
    const { asks, forget, hang, settled } = polled();
    await hang();
    if (what === "somebody acting on it") {
        forget("rog");
    }
    expect(await settled("back", what === "a new connection" ? {} : undefined)).toBe("back");
    expect(asks).toHaveLength(3);
});

const LINE = "▶ web-1a2b3c  web  running, pid 1  (started 2026-10-31T10:00:00.000Z)";

const listing = (answer: () => Promise<DeviceToolAnswer> = async () => ({ text: LINE, refused: false })) => {
    const clock = { at: 1_000 };
    const calls: string[] = [];
    const runs = createDeviceRuns({
        call: async (_device, tool) => {
            calls.push(tool);
            return tool === "app_status" ? await answer() : { text: "Stopped.", refused: false };
        },
        tunnels: () => ({ close: async () => true }),
        logger: { info: () => {} },
        now: () => clock.at,
    });
    return { calls, clock, runs };
};

test("a computer's runs are listed once for the polls of three seconds, with what this sandbox holds laid over each", async () => {
    const { calls, clock, runs } = listing();
    await Promise.all([runs.list("rog"), runs.list("rog")]);
    clock.at += 2_999;
    await runs.list("rog");
    expect(calls).toEqual(["app_status"]);
    clock.at += 1;
    await runs.list("rog");
    expect(calls).toEqual(["app_status", "app_status"]);
});

test("a start or a stop made here is in the very next list", async () => {
    const { calls, runs } = listing();
    await runs.list("rog");
    runs.started("rog", "web-1a2b3c", { name: "web", repo: "shop", ports: [] });
    expect(await runs.list("rog")).toMatchObject([{ id: "web-1a2b3c", repo: "shop" }]);
    await runs.stop("rog", "web-1a2b3c", {});
    await runs.list("rog");
    expect(calls).toEqual(["app_status", "app_status", "app_stop", "app_status"]);
});

test("stopping by name asks the computer now, however fresh the polls' list is", async () => {
    const { calls, runs } = listing();
    await runs.list("rog");
    await runs.stopNamed("rog", "web", "you");
    await runs.list("rog");
    expect(calls).toEqual(["app_status", "app_status", "app_stop", "app_status"]);
});

test("a computer that times out twice is not asked again by the next poll, and one that refuses is", async () => {
    const hung = listing(async () => {
        throw new DOMException("The operation timed out.", "TimeoutError");
    });
    const off = listing(async () => ({ text: "Run programs is switched off.", refused: true }));
    for (const { runs } of [hung, off, hung, off, hung, off]) {
        await expect(runs.list("rog")).rejects.toThrow();
    }
    expect([hung.calls.length, off.calls.length]).toEqual([2, 3]);
});
