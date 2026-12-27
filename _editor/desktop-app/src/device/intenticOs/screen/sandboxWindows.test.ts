import { windowRowsOf } from "./sandboxWindows";

// Which sandboxes may open windows, from `ic os screen status` and the names the app knows this computer's sandboxes by.
type Status = Parameters<typeof windowRowsOf>[0];
const status = (...sandboxes: Status[`sandboxes`][number][]): Status => ({ available: true, reason: null, sandboxes });
const rowOf = (sandbox: Status[`sandboxes`][number]) => windowRowsOf(status(sandbox), [])[0];

it(`lists every sandbox ic lists, by the app's name for it else its slug, in name order`, () => {
    const rows = windowRowsOf(
        status(
            { slug: `work`, allowed: true, trusted: true, controllers: true, kvm: false, socket: true },
            { slug: `lab`, allowed: false, trusted: false, controllers: false, kvm: true, socket: false, own: true },
        ),
        [
            { slug: `work`, name: `Website` },
            { slug: `lab`, name: `  ` },
            { slug: `elsewhere`, name: `Not on this screen` },
        ],
    );
    expect(rows).toEqual([
        { slug: `lab`, name: `lab`, allowed: false, trusted: false, controllers: false, kvm: true, own: true },
        { slug: `work`, name: `Website`, allowed: true, trusted: true, controllers: true, kvm: false, own: false },
    ]);
});

it(`shows trust only where windows are allowed, a device grant always, and grants nothing an older ic does not say`, () => {
    expect(rowOf({ slug: `gone`, allowed: false, trusted: true, socket: false })).toMatchObject({ trusted: false });
    // A device grant that is on is never hidden, whether or not the sandbox may show windows.
    expect(rowOf({ slug: `games`, allowed: false, controllers: true, kvm: true, socket: false })).toMatchObject({ controllers: true, kvm: true });
    expect(rowOf({ slug: `work`, allowed: true, socket: true })).toMatchObject({ trusted: false, controllers: false, kvm: false });
});
