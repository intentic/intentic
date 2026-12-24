import { resetSandboxScope } from "@intentic/extension-api";
import { computed, ref } from "vue";

// Pins that the cache is one sandbox's: an answer that left before a switch is not filed under the sandbox switched
// to, whose next ask fetches afresh. The daemon's address is stood in for; nothing here waits on one resolving.

jest.doMock("../../endpoint/useEndpoint", () => ({ useEndpoint: () => ({ daemonBase: ref(`https://box-a.test`) }) }));
const { lazyByPath } = await import("../lazyByPath");

// A load held open until the test answers it, one answer per ask.
const heldLoads = () => {
    const answers: ((value: string) => void)[] = [];
    const load = jest.fn((_path: string) => new Promise<string>((resolve) => void answers.push(resolve)));
    return { load, answer: (index: number, value: string) => answers[index]?.(value) };
};

// The answer's own handler runs a microtask after it resolves.
const settle = async (): Promise<void> => {
    await Promise.resolve();
    await Promise.resolve();
};

afterEach(() => {
    resetSandboxScope();
});

it(`files an answer under the path it was asked for`, async () => {
    const { load, answer } = heldLoads();
    const cache = lazyByPath(load);

    expect(cache.get(`shots/home.png`)).toBeUndefined();
    answer(0, `the home page`);
    await settle();

    expect(cache.get(`shots/home.png`)).toBe(`the home page`);
    expect(load).toHaveBeenCalledTimes(1);
});

it(`tells what it holds without asking for what it does not`, async () => {
    const { load, answer } = heldLoads();
    const cache = lazyByPath(load);
    expect(cache.peek(`shots/home.png`)).toBeUndefined();
    expect(load).not.toHaveBeenCalled();
    cache.get(`shots/home.png`);
    answer(0, `the home page`);
    await settle();
    expect(cache.peek(`shots/home.png`)).toBe(`the home page`);
});

it(`drops an answer from the sandbox left behind, and asks the next one afresh`, async () => {
    const { load, answer } = heldLoads();
    const cache = lazyByPath(load);
    cache.get(`shots/home.png`);

    resetSandboxScope();
    answer(0, `the other box's home page`);
    await settle();

    expect(cache.get(`shots/home.png`)).toBeUndefined();
    expect(load).toHaveBeenCalledTimes(2);
});

it(`wakes what reads a path when its answer lands, and nothing that reads another`, async () => {
    const { load, answer } = heldLoads();
    const cache = lazyByPath(load);
    const runs = { home: 0, about: 0 };
    const home = computed(() => {
        runs.home += 1;
        return cache.get(`shots/home.png`);
    });
    const about = computed(() => {
        runs.about += 1;
        return cache.get(`shots/about.png`);
    });
    expect([home.value, about.value]).toEqual([undefined, undefined]);

    answer(0, `the home page`);
    await settle();

    expect([home.value, about.value]).toEqual([`the home page`, undefined]);
    expect(runs).toEqual({ home: 2, about: 1 });
});

it(`starts a dropped path over for whatever was still waiting on it`, async () => {
    const { load, answer } = heldLoads();
    const cache = lazyByPath(load);
    const home = computed(() => cache.get(`shots/home.png`));
    expect(home.value).toBeUndefined();

    cache.drop(`shots/home.png`);
    expect(home.value).toBeUndefined();
    expect(load).toHaveBeenCalledTimes(2);
    // The answer already on its way is the file as it was, whenever it lands.
    answer(1, `the new home page`);
    answer(0, `the old home page`);
    await settle();

    expect(home.value).toBe(`the new home page`);
});

// An object URL keeps its bytes until it is revoked, so a cache of them says when each is let go.
describe(`values that hold something`, () => {
    let now = 0;
    beforeEach(() => {
        now = 100_000;
        jest.spyOn(performance, `now`).mockImplementation(() => now);
    });
    afterEach(() => {
        jest.restoreAllMocks();
    });

    // Each value weighs one, and three fit.
    const holding = (shown: readonly string[] = []) => {
        const released: string[] = [];
        const load = jest.fn(async (path: string) => `url of ${path}`);
        const cache = lazyByPath(load, {
            budget: 3,
            weigh: () => 1,
            shown: () => (value) => shown.includes(value),
            release: (value) => void released.push(value),
        });
        const ask = async (...paths: readonly string[]): Promise<void> => {
            for (const path of paths) {
                cache.get(path);
                await settle();
                now += 1;
            }
        };
        return { cache, load, released, ask };
    };
    const muchLater = (): void => {
        now += 10 * 60_000;
    };

    it(`lets the least recently asked go past the budget, and fetches it again when asked`, async () => {
        const { cache, load, released, ask } = holding();
        await ask(`a`, `b`, `c`);
        await ask(`a`);
        muchLater();
        await ask(`d`);

        expect(released).toEqual([`url of b`]);
        expect(cache.get(`a`)).toBe(`url of a`);
        expect(cache.get(`b`)).toBeUndefined();
        expect(load).toHaveBeenCalledTimes(5);
    });

    it(`keeps what is on screen, however long ago it was asked for`, async () => {
        const { released, ask } = holding([`url of a`, `url of b`]);
        await ask(`a`, `b`, `c`);
        muchLater();
        await ask(`d`);

        expect(released).toEqual([`url of c`]);
    });

    it(`keeps what was only just asked for, which is not on screen yet`, async () => {
        const { released, ask } = holding();
        await ask(`a`, `b`, `c`, `d`, `e`);
        expect(released).toEqual([]);

        muchLater();
        await ask(`f`);
        expect(released).toEqual([`url of a`, `url of b`, `url of c`]);
    });

    it(`lets a dropped value go, and everything it fetched when the sandbox changes`, async () => {
        const { cache, released, ask } = holding();
        await ask(`a`, `b`);
        cache.drop(`a`);
        expect(released).toEqual([`url of a`]);

        resetSandboxScope();
        expect(released).toEqual([`url of a`, `url of b`]);
    });

    it(`lets go of an answer that lands after the sandbox changed`, async () => {
        const { cache, released } = holding();
        cache.get(`a`);
        resetSandboxScope();
        await settle();

        expect(released).toEqual([`url of a`]);
    });

    it(`lets go of a value its owner gave up like one it fetched, and fetches it again when asked`, async () => {
        const { cache, load, released, ask } = holding();
        cache.put(`mine`, `url of mine`);
        cache.take(`mine`, `url of mine`);
        await ask(`a`, `b`, `c`);
        expect(cache.get(`mine`)).toBe(`url of mine`);
        expect(released).toEqual([]);

        muchLater();
        await ask(`a`, `b`, `c`, `d`);
        expect(released).toEqual([`url of mine`]);
        expect(cache.get(`mine`)).toBeUndefined();
        expect(load).toHaveBeenLastCalledWith(`mine`);
    });

    it(`never lets go of a value it was handed`, async () => {
        const { cache, released, ask } = holding();
        cache.put(`mine`, `url of mine`);
        await ask(`a`, `b`, `c`);
        muchLater();
        await ask(`d`);
        cache.drop(`mine`);
        resetSandboxScope();

        expect(released).not.toContain(`url of mine`);
    });
});
