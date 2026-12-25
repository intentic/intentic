import { DisposableStore, MutableDisposable, toDisposable } from "./lifecycle.js";

const throws = (message: string) => (): never => {
    throw new Error(message);
};

describe(`DisposableStore`, () => {
    it(`disposes everything it holds once, past a member that throws, then reports the failure`, () => {
        const store = new DisposableStore();
        const stopped: string[] = [];
        store.push(() => stopped.push(`before`));
        store.push(throws(`bad stop`));
        store.push(() => stopped.push(`after`));
        expect(() => store.dispose()).toThrow(`bad stop`);
        store.dispose();
        expect(stopped).toEqual([`before`, `after`]);
    });

    it(`aggregates when more than one member fails`, () => {
        const store = new DisposableStore();
        store.push(throws(`first`));
        store.push(throws(`second`));
        expect(() => store.dispose()).toThrow(AggregateError);
    });

    // An async boot step landing after shutdown began is a real race, not a caller error.
    it(`disposes a late arrival immediately instead of holding it`, () => {
        const store = new DisposableStore();
        store.dispose();
        const stop = jest.fn();
        store.add(toDisposable(stop));
        expect(stop).toHaveBeenCalledTimes(1);
        expect(store.size).toBe(0);
    });

    it(`releases one member early without touching the rest`, () => {
        const store = new DisposableStore();
        const stop = jest.fn();
        const other = jest.fn();
        const one = store.add(toDisposable(stop));
        store.push(other);
        store.deleteAndDispose(one);
        store.deleteAndDispose(one);
        expect(stop).toHaveBeenCalledTimes(1);
        expect(other).not.toHaveBeenCalled();
        expect(store.size).toBe(1);
    });

    it(`survives a member that disposes the store from inside its own teardown`, () => {
        const store = new DisposableStore();
        const stopped: string[] = [];
        store.push(() => {
            stopped.push(`reentrant`);
            store.dispose();
        });
        store.push(() => stopped.push(`sibling`));
        store.dispose();
        expect(stopped).toEqual([`reentrant`, `sibling`]);
    });
});

describe(`DisposableStore.disposeWithin`, () => {
    // The order a process's shutdown needs: the door that admits work closes before the work behind it.
    it(`stops the newest first, waits for asynchronous stops, and reports the failures of any`, async () => {
        const store = new DisposableStore();
        const stopped: string[] = [];
        store.push(async () => {
            await Bun.sleep(0);
            stopped.push(`services`);
        });
        store.push(throws(`threw`));
        store.push(() => Promise.reject(new Error(`rejected`)));
        store.push(() => stopped.push(`door`));
        const outcome = await store.disposeWithin(60_000);
        expect(stopped).toEqual([`door`, `services`]);
        expect(outcome).toEqual({ failed: [new Error(`threw`), new Error(`rejected`)], unfinished: 0 });
        expect(await store.disposeWithin(60_000)).toEqual({ failed: [], unfinished: 0 });
    });

    // A stop that never settles must not hold the exit.
    it(`gives up on a hanging stop at the deadline and counts it`, async () => {
        const store = new DisposableStore();
        store.push(() => new Promise(() => undefined));
        store.push(async () => undefined);
        expect((await store.disposeWithin(5)).unfinished).toBe(1);
    });
});

test("a slot releases what it held when another takes its place, and what is put into it after it was disposed", () => {
    const released: string[] = [];
    const slot = new MutableDisposable();
    const first = toDisposable(() => released.push("first"));
    slot.value = first;
    slot.value = first;
    expect(released).toEqual([]);
    slot.value = toDisposable(() => released.push("second"));
    slot.dispose();
    slot.value = toDisposable(() => released.push("late"));
    expect(released).toEqual(["first", "second", "late"]);
    expect(slot.value).toBeUndefined();
});
