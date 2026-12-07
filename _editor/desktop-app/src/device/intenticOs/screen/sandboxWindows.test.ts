import { windowRowsOf } from "./sandboxWindows";

// The card's rows, from `ic os screen status` and the names the app knows this computer's sandboxes by.

describe(`the sandbox windows card`, () => {
    it(`lists every sandbox ic lists, by the app's name for it else its slug, in name order`, () => {
        const rows = windowRowsOf(
            {
                available: true,
                reason: null,
                sandboxes: [
                    { slug: `work`, allowed: true, trusted: true, socket: true },
                    { slug: `lab`, allowed: false, trusted: false, socket: false },
                    { slug: `held`, allowed: true, trusted: false, socket: false },
                ],
            },
            [
                { slug: `work`, name: `Website` },
                { slug: `lab`, name: `  ` },
                { slug: `elsewhere`, name: `Not on this screen` },
            ],
        );
        expect(rows).toEqual([
            { slug: `held`, name: `held`, allowed: true, trusted: false, drawing: false },
            { slug: `lab`, name: `lab`, allowed: false, trusted: false, drawing: false },
            { slug: `work`, name: `Website`, allowed: true, trusted: true, drawing: true },
        ]);
    });

    it(`never says a sandbox is drawing that may not, whatever the socket says`, () => {
        const [row] = windowRowsOf({ available: true, reason: null, sandboxes: [{ slug: `work`, allowed: false, socket: true }] }, []);
        expect(row).toEqual({ slug: `work`, name: `work`, allowed: false, trusted: false, drawing: false });
    });

    it(`shows a sandbox as working like the owner's own apps only while it may show windows at all`, () => {
        const rows = windowRowsOf(
            {
                available: true,
                reason: null,
                sandboxes: [
                    { slug: `browser`, allowed: true, trusted: true, socket: false },
                    { slug: `gone`, allowed: false, trusted: true, socket: false },
                ],
            },
            [],
        );
        expect(rows.map((row) => [row.slug, row.trusted])).toEqual([
            [`browser`, true],
            [`gone`, false],
        ]);
    });

    it(`reads an ic from before the second switch as trusting nobody`, () => {
        const [row] = windowRowsOf({ available: true, reason: null, sandboxes: [{ slug: `work`, allowed: true, socket: true }] }, []);
        expect(row?.trusted).toBe(false);
    });
});
