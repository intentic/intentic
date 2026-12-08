import { offersNative, windowRowsOf } from "./sandboxWindows";

// The card's rows, from `ic os screen status` and the names the app knows this computer's sandboxes by.

describe(`the sandbox windows card`, () => {
    it(`lists every sandbox ic lists, by the app's name for it else its slug, in name order`, () => {
        const rows = windowRowsOf(
            {
                available: true,
                reason: null,
                sandboxes: [
                    { slug: `work`, allowed: true, trusted: true, controllers: true, kvm: false, socket: true },
                    { slug: `lab`, allowed: false, trusted: false, controllers: false, kvm: true, socket: false },
                    { slug: `held`, allowed: true, trusted: false, controllers: false, kvm: false, socket: false },
                ],
            },
            [
                { slug: `work`, name: `Website` },
                { slug: `lab`, name: `  ` },
                { slug: `elsewhere`, name: `Not on this screen` },
            ],
        );
        expect(rows).toEqual([
            { slug: `held`, name: `held`, allowed: true, trusted: false, drawing: false, controllers: false, kvm: false, docked: false },
            { slug: `lab`, name: `lab`, allowed: false, trusted: false, drawing: false, controllers: false, kvm: true, docked: false },
            { slug: `work`, name: `Website`, allowed: true, trusted: true, drawing: true, controllers: true, kvm: false, docked: false },
        ]);
    });

    it(`never says a sandbox is drawing that may not, whatever the socket says`, () => {
        const [row] = windowRowsOf({ available: true, reason: null, sandboxes: [{ slug: `work`, allowed: false, socket: true }] }, []);
        expect(row).toEqual({
            slug: `work`,
            name: `work`,
            allowed: false,
            trusted: false,
            drawing: false,
            controllers: false,
            kvm: false,
            docked: false,
        });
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

    it(`shows a device grant whether or not the sandbox may show windows, so one that is on is never hidden`, () => {
        const rows = windowRowsOf(
            {
                available: false,
                reason: `The screen service is not running.`,
                sandboxes: [
                    { slug: `games`, allowed: false, trusted: false, controllers: true, kvm: false, socket: false },
                    { slug: `winvm`, allowed: false, controllers: false, kvm: true, socket: false },
                ],
            },
            [],
        );
        expect(rows.map((row) => [row.slug, row.controllers, row.kvm])).toEqual([
            [`games`, true, false],
            [`winvm`, false, true],
        ]);
    });

    it(`reads an ic from before the device grants as granting neither`, () => {
        const [row] = windowRowsOf({ available: true, reason: null, sandboxes: [{ slug: `work`, allowed: true, trusted: true, socket: true }] }, []);
        expect([row?.controllers, row?.kvm]).toEqual([false, false]);
    });

    describe(`the sandbox in the dock`, () => {
        const status = {
            available: true,
            reason: null,
            sandboxes: [
                { slug: `alpha`, allowed: false, socket: false },
                { slug: `work`, allowed: true, trusted: false, socket: true },
                { slug: `zed`, allowed: true, trusted: true, socket: true },
            ],
        };
        const listed = [
            { slug: `alpha`, name: `Alpha`, platformId: `cm-alpha` },
            { slug: `work`, name: `Website`, platformId: `cm-work` },
            { slug: `zed`, name: `Zed`, platformId: null },
        ];

        it(`comes first and is marked, found by its platform id through this computer's list`, () => {
            const rows = windowRowsOf(status, listed, `cm-work`);
            expect(rows.map((row) => [row.slug, row.docked])).toEqual([
                [`work`, true],
                [`alpha`, false],
                [`zed`, false],
            ]);
        });

        it(`is no row at all when nothing is docked, or the docked sandbox does not run on this computer`, () => {
            for (const docked of [undefined, `cm-elsewhere`]) {
                expect(windowRowsOf(status, listed, docked).map((row) => [row.slug, row.docked])).toEqual([
                    [`alpha`, false],
                    [`work`, false],
                    [`zed`, false],
                ]);
            }
        });

        it(`offers to show windows and work like the owner's own apps in one press, until it does both`, () => {
            const docked = (slug: string): boolean => {
                const id = { alpha: `cm-alpha`, work: `cm-work`, zed: `cm-zed` }[slug];
                const rows = windowRowsOf(status, [...listed.slice(0, 2), { slug: `zed`, name: `Zed`, platformId: `cm-zed` }], id);
                return offersNative(rows[0]!);
            };
            // Off, and allowed in the amber frame: offered. Already like the owner's own apps: not.
            expect([docked(`alpha`), docked(`work`), docked(`zed`)]).toEqual([true, true, false]);
            // Never on a row that is not in the dock, whatever it may do.
            expect(
                windowRowsOf(status, listed, `cm-work`)
                    .filter((row) => !row.docked)
                    .some(offersNative),
            ).toBe(false);
        });
    });
});
