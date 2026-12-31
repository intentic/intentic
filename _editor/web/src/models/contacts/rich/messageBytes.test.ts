import { keepBytes } from "./messageBytes";

// A conversation's files are read once however many places draw them, held up to a budget, and asked for again after a
// read that failed.

const sized = (size: number): Blob => new Blob([new Uint8Array(size)]);

it(`reads a file once for everything that draws it, together or later`, async () => {
    const fetch = jest.fn(async (_message: string, _name: string) => sized(3));
    const bytes = keepBytes(fetch);
    const [first, second] = await Promise.all([bytes.read(`m1`, `a.csv`), bytes.read(`m1`, `a.csv`)]);
    expect(first).toBe(second);
    await bytes.read(`m1`, `a.csv`);
    expect(fetch).toHaveBeenCalledTimes(1);
    // The same name on another message is another file.
    await bytes.read(`m2`, `a.csv`);
    expect(fetch).toHaveBeenCalledTimes(2);
});

it(`lets go of what was read longest ago once past its budget, and never of the one just read`, async () => {
    const fetch = jest.fn(async (_message: string, name: string) => sized(name === `huge` ? 100 : 4));
    const bytes = keepBytes(fetch, 10);
    await bytes.read(`m`, `a`);
    await bytes.read(`m`, `b`);
    // Read again, so `b` is now the one read longest ago.
    await bytes.read(`m`, `a`);
    await bytes.read(`m`, `c`);
    await bytes.read(`m`, `a`);
    expect(fetch).toHaveBeenCalledTimes(3);
    await bytes.read(`m`, `b`);
    expect(fetch).toHaveBeenCalledTimes(4);
    await bytes.read(`m`, `huge`);
    await bytes.read(`m`, `huge`);
    expect(fetch).toHaveBeenCalledTimes(5);
});

it(`asks again after a read that failed`, async () => {
    let tries = 0;
    const bytes = keepBytes(async () => {
        tries += 1;
        if (tries === 1) {
            throw new Error(`asleep`);
        }
        return sized(1);
    });
    await expect(bytes.read(`m`, `a`)).rejects.toThrow(`asleep`);
    expect((await bytes.read(`m`, `a`)).size).toBe(1);
});
