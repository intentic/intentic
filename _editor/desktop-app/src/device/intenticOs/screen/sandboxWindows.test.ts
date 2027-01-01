import { windowRowsOf } from "./sandboxWindows";

// Which sandboxes may open windows, from `ic os screen status` and the names the app knows this computer's sandboxes by.
type Status = Parameters<typeof windowRowsOf>[0];
type Row = Status[`sandboxes`][number];
const row = (slug: string, more: Partial<Row>): Row => ({
    slug,
    allowed: true,
    trusted: false,
    controllers: false,
    kvm: false,
    microphone: `asks`,
    camera: `asks`,
    microvm: false,
    socket: false,
    own: false,
    gpuMemory: null,
    ...more,
});
const status = (...sandboxes: Row[]): Status => ({
    available: true,
    reason: null,
    sandboxes,
    gpuMemory: { available: false, reason: null, regions: [] },
});
const rowOf = (sandbox: Row) => windowRowsOf(status(sandbox), [])[0];

it(`lists every sandbox ic lists, by the app's name for it else its slug, in name order`, () => {
    const rows = windowRowsOf(
        status(
            row(`work`, { trusted: true, controllers: true, socket: true, microphone: `allowed`, camera: `refused` }),
            row(`lab`, { allowed: false, kvm: true, own: true }),
        ),
        [
            { slug: `work`, name: `Website` },
            { slug: `lab`, name: `  ` },
            { slug: `elsewhere`, name: `Not on this screen` },
        ],
    );
    expect(rows).toEqual([
        {
            slug: `lab`,
            name: `lab`,
            allowed: false,
            trusted: false,
            controllers: false,
            kvm: true,
            microphone: `asks`,
            camera: `asks`,
            microvm: false,
            own: true,
        },
        {
            slug: `work`,
            name: `Website`,
            allowed: true,
            trusted: true,
            controllers: true,
            kvm: false,
            microphone: `allowed`,
            camera: `refused`,
            microvm: false,
            own: false,
        },
    ]);
});

it(`shows trust only where windows are allowed, and a device grant always`, () => {
    expect(rowOf(row(`gone`, { allowed: false, trusted: true }))).toMatchObject({ trusted: false });
    // A device grant that is on is never hidden, whether or not the sandbox may show windows.
    expect(rowOf(row(`games`, { allowed: false, controllers: true, kvm: true }))).toMatchObject({ controllers: true, kvm: true });
});
