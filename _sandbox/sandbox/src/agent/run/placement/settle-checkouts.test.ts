import { useCheckoutFeed } from "../../../git/feed/checkout-feed.js";
import { settleCheckout } from "./settle-checkouts.js";

afterEach(() => useCheckoutFeed(undefined));

test("a checkout is settled again only once something moved in it", async () => {
    let generation = 1;
    useCheckoutFeed({ generation: async () => generation });
    const settled: string[] = [];
    // The settle writes the index, which the feed counts.
    const settle = async (dir: string): Promise<boolean> => {
        settled.push(dir);
        generation += 1;
        return true;
    };
    expect(await settleCheckout("/settle/a", settle)).toBe(true);
    expect(await settleCheckout("/settle/a", settle)).toBe(false);
    generation += 1;
    expect(await settleCheckout("/settle/a", settle)).toBe(true);
    expect(settled).toEqual(["/settle/a", "/settle/a"]);
});

test("a settle that did not run is asked again, and one nothing counts always runs", async () => {
    useCheckoutFeed({ generation: async (dir) => (dir === "/settle/b" ? 7 : undefined) });
    let busy = true;
    const settle = async (): Promise<boolean> => !busy;
    expect(await settleCheckout("/settle/b", settle)).toBe(false);
    busy = false;
    expect(await settleCheckout("/settle/b", settle)).toBe(true);
    expect(await settleCheckout("/settle/unwatched", settle)).toBe(true);
    expect(await settleCheckout("/settle/unwatched", settle)).toBe(true);
});
