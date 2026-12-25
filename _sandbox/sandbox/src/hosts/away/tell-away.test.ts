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

test("an uninstall reaches the owner wherever they are, a computer merely away skips whoever is at a screen, and its return replaces the word under the same tag", async () => {
    const push = sender();
    await tellComputerAway(push, { kind: "left", id: "jurek", left: { removing: "agent", reason: "ic uninstall" } }, 0);
    await tellComputerAway(push, { kind: "away", id: "jurek", since: 0 }, 18 * HOUR + 5);
    await tellComputerAway(push, { kind: "back", id: "jurek", since: 0 }, 20 * HOUR);
    expect(push.sent).toEqual([
        ["notify", expect.objectContaining({ body: "ic uninstall", tag: "computer-away-jurek" })],
        ["notifyIfAway", expect.objectContaining({ tag: "computer-away-jurek" })],
        ["withdraw", expect.objectContaining({ tag: "computer-away-jurek" })],
    ]);
});
