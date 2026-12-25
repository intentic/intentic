import { nextTick, ref } from "vue";
import { type ReadFacts, useLoaded } from "../loaded.js";

const facts = (patch: Partial<ReadFacts<string>> = {}): ReadFacts<string> => ({
    data: undefined,
    error: undefined,
    fetching: false,
    wanted: true,
    ...patch,
});

// A read held until the sandbox answers is a wait that is not the read's own: nobody is asking yet. Every read under a
// sandbox that woke used to say it had been loading the whole time.
test(`a read held for the sandbox starts its own wait when it is asked, and keeps that moment through a retry`, async () => {
    jest.useFakeTimers();
    try {
        jest.setSystemTime(1_000);
        const read = ref<ReadFacts<string>>(facts({ held: true }));
        const loaded = useLoaded(() => read.value, { join: false });
        expect(loaded.value).toMatchObject({ state: `waiting`, since: 1_000, held: true });

        jest.setSystemTime(21_000);
        read.value = facts({ held: true, fetching: true });
        await nextTick();
        expect(loaded.value).toMatchObject({ state: `waiting`, since: 21_000 });
        expect(loaded.value).not.toHaveProperty(`held`);

        jest.setSystemTime(25_000);
        read.value = facts({ fetching: true, retry: () => undefined });
        await nextTick();
        expect(loaded.value).toMatchObject({ state: `waiting`, since: 21_000 });

        read.value = facts({ held: true, data: `rows` });
        await nextTick();
        expect(loaded.value).toMatchObject({ state: `ready`, data: `rows` });
    } finally {
        jest.useRealTimers();
    }
});
