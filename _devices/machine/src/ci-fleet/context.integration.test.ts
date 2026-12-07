import { fakeSys, testContext } from "./ci-fleet-testing.js";

const settled = async (): Promise<void> => await new Promise<void>((done) => setImmediate(done));

/* The service's busy count: an update restarts the service the moment the last request or pass lets go, told by the
   count itself rather than looked for on a timer (2026-12-07). */

test("idle settles at once with nothing held, and only when the last hold is released", async () => {
    const { context } = await testContext(fakeSys());
    await context.busy.idle();
    const first = context.busy.hold();
    const second = context.busy.hold();
    let idle = false;
    void context.busy.idle().then(() => (idle = true));
    first();
    // A release twice is one release.
    first();
    await settled();
    expect(idle).toBe(false);
    second();
    await settled();
    expect(idle).toBe(true);
    expect(context.busy.count()).toBe(0);
});
