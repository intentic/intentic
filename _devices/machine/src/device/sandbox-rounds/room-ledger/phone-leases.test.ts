import { IDLE_MS, PLACE_MS, SHARED_MS } from "@intentic/sandbox-contract/policy/phone-lease-book";
import { PhoneLeaseAnswerSchema } from "@intentic/sandbox-contract/schemas/room-ledger";
import { createMachinePhoneLeases } from "./phone-leases.js";

const leasesOf = () => {
    let at = 0;
    const leases = createMachinePhoneLeases({ now: () => at });
    return {
        take: (link: string, serial?: string, busyMs = 30_000) =>
            PhoneLeaseAnswerSchema.parse(leases.ask(link, serial === undefined ? { op: "take", busyMs } : { op: "take", serial, busyMs })),
        release: (link: string, serial?: string) => leases.ask(link, serial === undefined ? { op: "release" } : { op: "release", serial }),
        pass: (ms: number) => {
            at += ms;
        },
    };
};

test("a phone is one sandbox's at a time: another is told for how long it has been held, when it comes free, and its place", () => {
    const { take, pass } = leasesOf();
    expect(take("sandbox-a", "R5C")).toEqual({ lent: true });
    pass(10_000);
    expect(take("sandbox-b", "R5C")).toEqual({ lent: false, heldForMs: 10_000, freeInMs: 20_000 + IDLE_MS, ahead: 0 });
    expect(take("sandbox-c", "R5C")).toMatchObject({ lent: false, ahead: 1 });
    // Another phone on the same computer is another lease; the one attached alone is any of them.
    expect(take("sandbox-b", "PIXEL")).toEqual({ lent: true });
    expect(take("sandbox-c")).toMatchObject({ lent: false });
    // The holder's own calls go on.
    expect(take("sandbox-a", "R5C")).toEqual({ lent: true });
});

test("a sandbox's release lends the phone to the first in line, not to whoever asks first", () => {
    const { take, release } = leasesOf();
    take("sandbox-a", "R5C");
    take("sandbox-b", "R5C");
    take("sandbox-c", "R5C");
    release("sandbox-a", "R5C");
    expect(take("sandbox-c", "R5C")).toMatchObject({ lent: false, ahead: 1 });
    expect(take("sandbox-b", "R5C")).toEqual({ lent: true });
});

test("a hold ends by itself once its calls have gone quiet, and a place in line once its sandbox stopped asking", () => {
    const { take, pass } = leasesOf();
    take("sandbox-a", "R5C", 30_000);
    pass(30_000 + IDLE_MS - 1);
    expect(take("sandbox-b", "R5C")).toMatchObject({ lent: false, freeInMs: 1 });
    pass(1);
    // B's place is kept PLACE_MS past its last ask, so the phone is B's to take, not C's.
    expect(take("sandbox-c", "R5C")).toMatchObject({ lent: false, heldForMs: 0, ahead: 1 });
    pass(PLACE_MS);
    expect(take("sandbox-c", "R5C")).toEqual({ lent: true });
});

test("a sandbox others wait for keeps the phone for its share, never in the middle of a call", () => {
    const { take, pass } = leasesOf();
    take("sandbox-a", "R5C", 60_000);
    for (let elapsed = 60_000; elapsed < SHARED_MS; elapsed += 60_000) {
        pass(60_000);
        expect(take("sandbox-a", "R5C", 60_000)).toEqual({ lent: true });
        // B asks again within its place's keeping, as a waiting call does.
        take("sandbox-b", "R5C");
    }
    // Its share is over once its last call is: its next call waits, and the phone is B's.
    pass(60_000);
    expect(take("sandbox-a", "R5C", 60_000)).toMatchObject({ lent: false });
    expect(take("sandbox-b", "R5C")).toEqual({ lent: true });
});
