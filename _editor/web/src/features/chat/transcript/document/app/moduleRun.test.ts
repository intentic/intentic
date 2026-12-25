import { moduleRun } from "./moduleRun";

// A module made by hand: `alloc` answers 1024 and `handle` puts the length before the event and answers where that is, so
// its screen is the event itself. `body` runs first.
const moduleOf = (body: readonly number[] = [], names: readonly string[] = [`memory`, `alloc`, `handle`]): string => {
    const section = (id: number, held: readonly number[]): number[] => [id, held.length, ...held];
    const code = (instructions: readonly number[]): number[] => [instructions.length + 2, 0, ...instructions, 0x0b];
    const kinds: Readonly<Record<string, readonly number[]>> = { memory: [2, 0], alloc: [0, 0], handle: [0, 1] };
    return Buffer.from([
        0x00,
        0x61,
        0x73,
        0x6d,
        1,
        0,
        0,
        0,
        ...section(1, [2, 0x60, 1, 0x7f, 1, 0x7f, 0x60, 2, 0x7f, 0x7f, 1, 0x7f]),
        ...section(3, [2, 0, 1]),
        ...section(5, [1, 0, 1]),
        ...section(7, [names.length, ...names.flatMap((name) => [name.length, ...Buffer.from(name), ...kinds[name]!])]),
        ...section(10, [2, ...code([0x41, 0x80, 0x08]), ...code([...body, 0x41, 0xfc, 0x07, 0x20, 1, 0x36, 2, 0, 0x41, 0xfc, 0x07])]),
    ]).toString(`base64`);
};

it(`hands a module each event in its own memory, and reads its answer out of it`, async () => {
    const call = moduleRun();
    expect(await call({ module: moduleOf() })).toBe(``);
    expect(await call({ event: `{"event":"press","id":"Zażółć"}` })).toBe(`{"event":"press","id":"Zażółć"}`);
});

it(`says why a module cannot run, and what one did that it may not`, async () => {
    const GROW = [0x41, 0x88, 0x27, 0x40, 0, 0x1a];
    const ELSEWHERE = [0x41, 0x7c, 0x0f];
    const failing = async (module: string): Promise<string> => {
        const call = moduleRun();
        try {
            await call({ module });
            return await call({ event: `{}` });
        } catch (error) {
            return String(error);
        }
    };
    expect(await failing(moduleOf([], [`memory`, `alloc`]))).toContain(`does not export the function "handle"`);
    expect(await failing(moduleOf([0x00]))).toMatch(/unreachable/i);
    expect(await failing(moduleOf(GROW))).toContain(`more than 256 MB`);
    expect(await failing(moduleOf(ELSEWHERE))).toContain(`holds no screen`);
    expect(await failing(`bm90IG9uZQ==`)).toMatch(/error/i);
});
