import { loopTurns } from "./loop-turns.js";

const busyFor = (ms: number): void => {
    const until = performance.now() + ms;
    while (performance.now() < until) {
        // Held on purpose, as a slice of work holds it.
    }
};

test("gives each slice a turn of the loop to itself, however many works are under way", async () => {
    let turns = 0;
    let counting = true;
    const count = (): void => {
        turns += 1;
        if (counting) {
            setImmediate(count);
        }
    };
    count();
    const slices: number[] = [];
    const work = async (): Promise<void> => {
        const turn = loopTurns();
        for (let step = 0; step < 4; step += 1) {
            await turn();
            slices.push(turns);
            busyFor(5);
        }
    };
    await Promise.all([work(), work(), work()]);
    counting = false;
    expect(slices).toHaveLength(12);
    expect(new Set(slices).size).toBe(12);
});

test("asks for no turn while its slice has time left", async () => {
    const turn = loopTurns();
    await turn();
    expect(turn()).toBeUndefined();
    busyFor(5);
    expect(turn()).toBeInstanceOf(Promise);
});
