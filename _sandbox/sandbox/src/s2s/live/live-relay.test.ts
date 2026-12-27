import type { CallRelay } from "@intentic/api-contract/ingress";
import { createLiveRelay } from "./live-relay.js";

// The passes to the platform's relay, by a clock the test holds: asked for once, kept for half their life, and a call is
// never held up or turned down by a platform that has none or does not answer.

const TURN: CallRelay = { iceServers: [{ urls: ["turn:relay.test:3478"], username: "u", credential: "c" }] };

const relayWith = (answers: (() => Promise<CallRelay | undefined>)[]) => {
    const clock = { now: 1_000_000 };
    let asked = 0;
    const relay = createLiveRelay(
        async () => {
            const answer = answers[Math.min(asked, answers.length - 1)];
            asked += 1;
            return answer?.();
        },
        () => clock.now,
    );
    return { relay, clock, asked: () => asked };
};

test("passes are asked for once, by however many windows, until half their life is gone", async () => {
    const { relay, clock, asked } = relayWith([async () => ({ ...TURN, until: 1_000_000 + 60 * 60_000 })]);
    const [first, second] = await Promise.all([relay.ice(), relay.ice()]);
    expect(first).toEqual(second);
    expect(first).toMatchObject({ relay: true, until: 1_000_000 + 60 * 60_000 });
    expect(first.iceServers.at(-1)).toEqual(TURN.iceServers[0] as never);
    clock.now += 29 * 60_000;
    await relay.ice();
    expect(asked()).toBe(1);
    clock.now += 2 * 60_000;
    await relay.ice();
    expect(asked()).toBe(2);
});

test("a platform with no relay leaves STUN alone, and is not asked again for a while", async () => {
    const { relay, clock, asked } = relayWith([async () => undefined]);
    const ice = await relay.ice();
    expect(ice.relay).toBe(false);
    expect(ice.iceServers.length).toBeGreaterThan(0);
    clock.now += 59 * 60_000;
    await relay.ice();
    expect(asked()).toBe(1);
});

test("one that does not answer is asked again soon, and passes still good are used meanwhile", async () => {
    const down = async (): Promise<never> => {
        throw new Error("down");
    };
    const { relay, clock } = relayWith([down, async () => ({ ...TURN, until: 1_000_000 + 10 * 60_000 }), down]);
    expect((await relay.ice()).relay).toBe(false);
    clock.now += 60_000;
    expect((await relay.ice()).relay).toBe(true);
    clock.now += 5 * 60_000;
    expect((await relay.ice()).relay).toBe(true);
    clock.now += 5 * 60_000;
    expect((await relay.ice()).relay).toBe(false);
});
