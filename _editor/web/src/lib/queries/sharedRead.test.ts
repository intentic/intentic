import { computed, effectScope, onScopeDispose, ref } from "vue";
import { sharedRead } from "./sharedRead";

// One subscription behind every row that draws the same answer: made once, shared, and let go with its last reader.

const counted = () => {
    const seen = { made: 0, stopped: 0 };
    const source = ref(1);
    const read = sharedRead(() => {
        seen.made += 1;
        onScopeDispose(() => (seen.stopped += 1));
        return computed(() => source.value * 10);
    });
    return { seen, source, read };
};

it(`makes one read for every reader, live for all of them, and stops it with the last`, () => {
    const { seen, source, read } = counted();
    const [first, second] = [effectScope(), effectScope()];
    const a = first.run(read)!;
    const b = second.run(read)!;
    expect(seen.made).toBe(1);

    // The reader that made it leaves, and it stands for the one that stayed.
    first.stop();
    source.value = 2;
    expect([a.value, b.value]).toEqual([20, 20]);
    expect(seen.stopped).toBe(0);

    second.stop();
    expect(seen.stopped).toBe(1);
});

it(`starts afresh for a reader that comes after everyone left`, () => {
    const { seen, read } = counted();
    const first = effectScope();
    first.run(read);
    first.stop();
    const later = effectScope();
    later.run(read);
    expect(seen).toEqual({ made: 2, stopped: 1 });
    later.stop();
});

it(`keeps nothing for a caller no scope will ever end`, () => {
    const { seen, read } = counted();
    read();
    read();
    expect(seen.made).toBe(2);
});
