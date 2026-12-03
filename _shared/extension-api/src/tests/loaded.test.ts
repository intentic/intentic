import { nextTick, ref } from "vue";
import { loadedFrom, type ReadFacts, useLoaded } from "../loaded.js";

const facts = (patch: Partial<ReadFacts<string>> = {}): ReadFacts<string> => ({
    data: undefined,
    error: undefined,
    fetching: false,
    wanted: true,
    ...patch,
});

// A READ HELD UNTIL THE SANDBOX ANSWERS is a wait that is not the read's own: nobody is asking yet. Environment, Secrets
// and Usage each ticked "Still loading · 16s · Try again" beside the shell's "Starting… 16s" while a sandbox woke, and
// the moment it answered, every read under it said it had been loading the whole time.
describe(`a read held for the sandbox`, () => {
    it(`is a wait marked held, and only while nothing is being asked`, () => {
        expect(loadedFrom(facts({ held: true }), 7)).toEqual({ state: `waiting`, since: 7, retry: undefined, held: true });
        expect(loadedFrom(facts({ held: true, fetching: true }), 7)).not.toHaveProperty(`held`);
        expect(loadedFrom(facts({ held: true, data: `rows` }), 7)).toMatchObject({ state: `ready`, data: `rows` });
        expect(loadedFrom(facts({ held: true, wanted: false }), 7)).toEqual({ state: `idle` });
        expect(loadedFrom(facts(), 7)).not.toHaveProperty(`held`);
    });

    it(`starts the read's own wait when it is asked, not when the sandbox went away`, async () => {
        jest.useFakeTimers();
        try {
            jest.setSystemTime(1_000);
            const read = ref<ReadFacts<string>>(facts({ held: true }));
            const loaded = useLoaded(() => read.value, { join: false });
            expect(loaded.value).toMatchObject({ state: `waiting`, since: 1_000, held: true });

            jest.setSystemTime(21_000);
            read.value = facts({ fetching: true });
            await nextTick();
            expect(loaded.value).toMatchObject({ state: `waiting`, since: 21_000 });
            expect(loaded.value).not.toHaveProperty(`held`);

            // A wait that was never held keeps the moment it began through a try in flight.
            jest.setSystemTime(25_000);
            read.value = facts({ fetching: true, retry: () => undefined });
            await nextTick();
            expect(loaded.value).toMatchObject({ state: `waiting`, since: 21_000 });
        } finally {
            jest.useRealTimers();
        }
    });
});
