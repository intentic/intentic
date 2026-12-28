import { unstubbed } from "@intentic/testing";
import type { Services } from "../composition.js";
import { createDomainEvents } from "../seams/domain-events.js";
import { startS2s } from "./s2s-slice.js";

// The wake secret a person off the roster was handed is replaced at boot and then whenever someone's access is revoked,
// heard on the domain bus rather than looked for on a clock; the outbox runs on its own due timer from the start.

test("sweeps leavers at boot and on each access revocation, starts the outbox, and keeps no timer of its own", () => {
    jest.useFakeTimers();
    try {
        const sweepLeavers = jest.fn(async () => undefined);
        const announceMove = jest.fn(async () => undefined);
        const sweepLarge = jest.fn(async () => undefined);
        const stopOutbox = jest.fn();
        const catchUp = jest.fn(async (_signal: AbortSignal) => undefined);
        const events = createDomainEvents(() => undefined);
        const services = {
            s2s: unstubbed<Services["s2s"]>("s2s", { sweepLeavers, announceMove, sweepLarge, looks: unstubbed<Services["s2s"]["looks"]>("s2s.looks", { catchUp }), outbox: unstubbed<Services["s2s"]["outbox"]>("s2s.outbox", { start: () => stopOutbox }) }),
            s2sIdentity: unstubbed<Services["s2sIdentity"]>("s2sIdentity", { onRotated: () => () => undefined }),
            events,
            logger: unstubbed<Services["logger"]>("logger", {}),
        };
        const stop = startS2s(services);
        expect(sweepLeavers).toHaveBeenCalledTimes(1);
        // Where this sandbox is now is told once, at boot: its host is this process's configuration.
        expect(announceMove).toHaveBeenCalledTimes(1);
        // Parts of large files whose message never came are cleared once, at boot.
        expect(sweepLarge).toHaveBeenCalledTimes(1);
        expect(jest.getTimerCount()).toBe(0);
        // Earlier messages' pictures are looked at from the start, until the daemon stops.
        expect(catchUp.mock.calls[0]?.[0].aborted).toBe(false);

        events.publish("access.revoked", { email: "leaver@example.com" });
        expect(sweepLeavers).toHaveBeenCalledTimes(2);

        stop();
        expect(stopOutbox).toHaveBeenCalledTimes(1);
        expect(catchUp.mock.calls[0]?.[0].aborted).toBe(true);
        events.publish("access.revoked", { email: "another@example.com" });
        expect(sweepLeavers).toHaveBeenCalledTimes(2);
        expect(announceMove).toHaveBeenCalledTimes(1);
    } finally {
        jest.useRealTimers();
    }
});
