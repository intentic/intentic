import { createCheckoutFills } from "./checkout-fills.js";

// Lets every promise already due settle.
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

test("a repository's checkouts are written three at once, the next as one ends, and another repository's beside them", async () => {
    const fills = createCheckoutFills();
    const running: string[] = [];
    const ends = new Map<string, () => void>();
    const write = (repo: string, target: string): Promise<void> =>
        fills.start(repo, target, () => {
            running.push(target);
            return new Promise((resolve) => ends.set(target, resolve));
        });
    const written = [write("app", "a1"), write("app", "a2"), write("app", "a3"), write("app", "a4"), write("site", "s1")];
    await turn();
    expect(running.toSorted()).toEqual(["a1", "a2", "a3", "s1"]);
    ends.get("a1")?.();
    await turn();
    expect(running).toContain("a4");
    for (const end of ends.values()) {
        end();
    }
    await Promise.all(written);
});

test("whoever waits for a checkout's files waits until they are written or were not to be, and is told of neither", async () => {
    const fills = createCheckoutFills();
    await fills.settled("a1");
    const { promise, reject } = Promise.withResolvers<void>();
    const filled = fills.start("app", "a1", () => promise);
    let over = false;
    const waited = fills.settled("a1").then(() => {
        over = true;
    });
    await turn();
    expect(over).toBe(false);
    reject(new Error("No space left on device"));
    await expect(filled).rejects.toThrow("No space left");
    await waited;
    expect(over).toBe(true);
});
