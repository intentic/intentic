import { BoundedMap, cachedAsync, freshness, held, lastKnown } from "./held.js";

const clock = () => {
    let at = 1_000;
    return {
        now: (): number => at,
        advance: (ms: number): void => {
            at += ms;
        },
    };
};

describe("freshness", () => {
    it("is stale until taken, fresh until the bound, and stale again on a reported change", () => {
        const time = clock();
        const reading = freshness({ maxAgeMs: 10, now: time.now });
        expect(reading.fresh()).toBe(false);
        reading.taken();
        time.advance(10);
        expect(reading.fresh()).toBe(true);
        time.advance(1);
        expect(reading.fresh()).toBe(false);
        reading.taken();
        reading.changed();
        expect(reading.fresh()).toBe(false);
    });
});

describe("held", () => {
    it("reads once per key while the feed is quiet, and again past the bound", () => {
        const time = clock();
        const readings = held<string, number>({ maxAgeMs: 10, now: time.now });
        let reads = 0;
        const read = (): number => ++reads;
        expect([readings.get("a", read), readings.get("a", read)]).toEqual([1, 1]);
        time.advance(11);
        expect(readings.get("a", read)).toBe(2);
    });

    it("reads again for a key the feed named, and for every key after an unnamed change", () => {
        const time = clock();
        const readings = held<string, string>({ maxAgeMs: 10_000, now: time.now });
        readings.get("a", () => "a1");
        readings.get("b", () => "b1");
        readings.drop("a");
        expect([readings.get("a", () => "a2"), readings.get("b", () => "b2")]).toEqual(["a2", "b1"]);
        readings.clear();
        expect(readings.get("b", () => "b3")).toBe("b3");
    });

    it("lets go of a key nobody asks for again once it is past the bound", () => {
        const time = clock();
        const readings = held<string, number>({ maxAgeMs: 10, now: time.now });
        readings.get("gone", () => 1);
        time.advance(11);
        readings.get("other", () => 2);
        expect(readings.size()).toBe(1);
    });
});

describe("BoundedMap", () => {
    it("drops the least recently written key past its limit", () => {
        const map = new BoundedMap<string, number>(2);
        map.set("a", 1).set("b", 2).set("a", 3).set("c", 4);
        expect([...map.entries()]).toEqual([
            ["a", 3],
            ["c", 4],
        ]);
    });
});

describe("cachedAsync", () => {
    const deferred = <T>() => Promise.withResolvers<T>();

    it("shares the load in flight, then serves it until the bound", async () => {
        const time = clock();
        const cache = cachedAsync<string, number>({ ttlMs: 10, now: time.now });
        const pending = deferred<number>();
        let loads = 0;
        const load = (): Promise<number> => {
            loads += 1;
            return loads === 1 ? pending.promise : Promise.resolve(loads);
        };
        const both = Promise.all([cache.get("a", load), cache.get("a", load)]);
        pending.resolve(1);
        expect(await both).toEqual([1, 1]);
        expect(await cache.get("a", load)).toBe(1);
        expect(cache.peek("a")).toBe(1);
        time.advance(10);
        expect(cache.peek("a")).toBeUndefined();
        expect(await cache.get("a", load)).toBe(2);
        expect(loads).toBe(2);
    });

    it("never holds a failure, nor a value keep refuses", async () => {
        const cache = cachedAsync<string, number>({ ttlMs: 1_000, keep: (value) => value > 0, now: clock().now });
        await expect(cache.get("a", () => Promise.reject(new Error("down")))).rejects.toThrow("down");
        await expect(
            cache.get("a", () => {
                throw new Error("threw");
            }),
        ).rejects.toThrow("threw");
        expect(await cache.get("a", async () => 0)).toBe(0);
        expect(cache.size()).toBe(0);
        expect(await cache.get("a", async () => 5)).toBe(5);
        expect(cache.size()).toBe(1);
    });

    it("evicts the oldest past maxEntries, and sweeps keys nobody asks for again", async () => {
        const time = clock();
        const cache = cachedAsync<string, string>({ ttlMs: 10, maxEntries: 2, now: time.now });
        for (const key of ["a", "b", "c"]) {
            await cache.get(key, async () => key);
        }
        expect([cache.peek("a"), cache.peek("b"), cache.peek("c")]).toEqual([undefined, "b", "c"]);
        time.advance(11);
        await cache.get("d", async () => "d");
        expect(cache.size()).toBe(1);
    });

    it("loads afresh when asked, and a drop keeps the load in flight from landing", async () => {
        const cache = cachedAsync<string, number>({ ttlMs: 1_000, now: clock().now });
        await cache.get("a", async () => 1);
        expect(await cache.get("a", async () => 2, { fresh: true })).toBe(2);
        const pending = deferred<number>();
        const loading = cache.get("b", () => pending.promise);
        cache.drop("b");
        pending.resolve(3);
        expect(await loading).toBe(3);
        expect(cache.peek("b")).toBeUndefined();
    });
});

describe("lastKnown", () => {
    // A reading each test lets land when it says so.
    const readings = () => {
        const asked: { readonly land: (value: string | undefined) => void; readonly fail: () => void }[] = [];
        const load = (): Promise<string | undefined> =>
            new Promise((resolve, reject) => {
                asked.push({ land: resolve, fail: () => reject(new Error("unreadable")) });
            });
        return { asked, load };
    };
    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
    const setup = (firstWaitMs = 60_000) => {
        const time = clock();
        const news: string[] = [];
        const known = lastKnown<string, string | undefined>({
            refreshMs: 10,
            firstWaitMs,
            forgetMs: 100,
            changed: (key) => news.push(key),
            now: time.now,
        });
        return { time, news, known, ...readings() };
    };

    it("waits for a first reading once, however many ask, and then answers without reading", async () => {
        const { known, asked, load, news } = setup();
        const first = Promise.all([known.get("a", load), known.get("a", load)]);
        await settle();
        asked[0]!.land("one");
        expect(await first).toEqual(["one", "one"]);
        expect(await known.get("a", load)).toBe("one");
        expect([asked.length, news]).toEqual([1, []]);
    });

    it("gives an old answer at once, reads once behind it, and says so only when the new one differs", async () => {
        const { known, asked, load, news, time } = setup();
        const first = known.get("a", load);
        await settle();
        asked[0]!.land("one");
        await first;
        time.advance(10);
        expect([await known.get("a", load), await known.get("a", load)]).toEqual(["one", "one"]);
        expect(asked).toHaveLength(2);
        asked[1]!.land("one");
        await settle();
        expect(news).toEqual([]);
        time.advance(10);
        await known.get("a", load);
        asked[2]!.land("two");
        await settle();
        expect(news).toEqual(["a"]);
        expect(await known.get("a", load)).toBe("two");
    });

    it("goes on without a first reading that is slow, and says when it lands with something", async () => {
        const { known, asked, load, news } = setup(0);
        expect(await known.get("a", load)).toBeUndefined();
        asked[0]!.land("one");
        await settle();
        expect([news, await known.get("a", load)]).toEqual([["a"], "one"]);
        expect(await known.get("b", load)).toBeUndefined();
        asked[1]!.land(undefined);
        await settle();
        expect(news).toEqual(["a"]);
    });

    it("tells a waiting ask its reading failed, and keeps the last answer when a refresh does", async () => {
        const { known, asked, load, time } = setup();
        const first = known.get("a", load);
        await settle();
        asked[0]!.fail();
        await expect(first).rejects.toThrow("unreadable");
        const again = known.get("a", load);
        await settle();
        asked[1]!.land("one");
        await again;
        time.advance(10);
        await known.get("a", load);
        asked[2]!.fail();
        await settle();
        expect(await known.get("a", load)).toBe("one");
        expect(asked).toHaveLength(4);
    });

    it("forgets an answer past the bound: the next ask waits as for a first one", async () => {
        const { known, asked, load, time } = setup();
        const first = known.get("a", load);
        await settle();
        asked[0]!.land("one");
        await first;
        time.advance(100);
        const later = known.get("a", load);
        await settle();
        asked[1]!.land("two");
        expect(await later).toBe("two");
        expect(known.size()).toBe(1);
    });
});
