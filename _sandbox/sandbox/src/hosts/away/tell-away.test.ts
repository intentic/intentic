import type { PushNotification } from "@intentic/sandbox-contract/schemas/push";
import { tellComputerAway } from "./tell-away.js";

const HOUR = 3_600_000;

const sender = () => {
    const sent: [string, PushNotification][] = [];
    const record = (how: string) => async (notification: PushNotification) => {
        sent.push([how, notification]);
        return { delivered: 1, failed: 0 };
    };
    return { sent, notify: record("notify"), notifyIfAway: record("notifyIfAway"), withdraw: record("withdraw") };
};

test("an uninstall reaches the owner wherever they are, saying what started it", async () => {
    const push = sender();
    await tellComputerAway(push, { kind: "left", id: "jurek", left: { removing: "agent", reason: "ic uninstall: Remove everything" } }, 0);
    expect(push.sent).toEqual([
        [
            "notify",
            expect.objectContaining({
                title: "jurek was uninstalled",
                body: "ic uninstall: Remove everything",
                tag: "computer-away-jurek",
                requireInteraction: true,
            }),
        ],
    ]);
});

test("a computer merely away skips whoever is at a screen, and its return replaces the word under the same tag", async () => {
    const push = sender();
    await tellComputerAway(push, { kind: "away", id: "jurek", since: 0 }, 18 * HOUR + 5);
    await tellComputerAway(push, { kind: "back", id: "jurek", since: 0 }, 20 * HOUR);
    expect(push.sent).toEqual([
        ["notifyIfAway", expect.objectContaining({ title: "jurek has been away for 18 hours", tag: "computer-away-jurek" })],
        ["withdraw", expect.objectContaining({ title: "jurek is back", tag: "computer-away-jurek" })],
    ]);
});
