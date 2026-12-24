import { ref } from "vue";
import { hold, useNotifications } from "./notifications";

// Pins the store's two halves: receipts (imperative; the host owns timing) and held conditions/questions
// (re-derived from source on every read, so "on screen" can't drift from "true").

describe(`receipts`, () => {
    it(`carries a way back only when the action has one`, () => {
        const { receipt, say, dismissReceipt } = useNotifications();
        say(`Path copied`);
        expect(receipt.value?.actions).toBeUndefined();

        const undo = (): void => {};
        say(`12 agents archived`, undo);
        expect(receipt.value?.actions?.[0]?.label).toBe(`Undo`);
        expect(receipt.value?.actions?.[0]?.run).toBe(undo);
        dismissReceipt();
    });

    it(`lets a completion replace a problem, so the channel is never stale`, () => {
        const { receipt, say, warn, dismissReceipt } = useNotifications();
        warn(`Couldn't draft a commit message.`);
        say(`Path copied`);
        expect(receipt.value?.tone).toBe(`done`);
        dismissReceipt();
    });

    // An outcome nobody watched end waits its turn instead: two ending together are both read, and one raised by hand
    // over a queued one does not lose it.
    it(`queues a receipt behind the one showing, and brings back one a receipt raised by hand replaced`, () => {
        const { receipt, say, queue, dismissReceipt } = useNotifications();
        queue({ title: `Runner omen added` });
        queue({ title: `Runner rog added` });
        expect(receipt.value?.title).toBe(`Runner omen added`);
        say(`Path copied`);
        expect(receipt.value?.title).toBe(`Path copied`);
        dismissReceipt();
        expect(receipt.value?.title).toBe(`Runner omen added`);
        dismissReceipt();
        expect(receipt.value?.title).toBe(`Runner rog added`);
        dismissReceipt();
        expect(receipt.value).toBeUndefined();
    });
});

describe(`held conditions and questions`, () => {
    const titles = (): readonly string[] => useNotifications().notifications.value.map((entry) => entry.title);

    // No raise/remove pair: presence is re-derived from the source every read. The source must return reactive state
    // (ref/computed) for the lane to notice a change.
    it(`is on screen exactly while its source says it is true`, () => {
        const degraded = ref(false);
        const stop = hold(`test:transport`, () => (degraded.value ? { kind: `condition`, title: `Limited connection` } : undefined));
        expect(titles()).not.toContain(`Limited connection`);
        degraded.value = true;
        expect(titles()).toContain(`Limited connection`);
        degraded.value = false;
        expect(titles()).not.toContain(`Limited connection`);
        stop();
    });

    it(`replaces a source registered twice rather than stacking it`, () => {
        const stop = hold(`test:dupe`, () => ({ kind: `condition`, title: `First` }));
        hold(`test:dupe`, () => ({ kind: `condition`, title: `Second` }));
        expect(titles().filter((title) => title === `Second`)).toHaveLength(1);
        expect(titles()).not.toContain(`First`);
        stop();
    });

    // Order is stack position: the lane grows upward from the corner, so the last item sits fixed and the first is
    // the one that moves when height changes.
    it(`orders receipt above condition above question, so nothing shifts under the pointer`, () => {
        const stops = [
            hold(`test:question`, () => ({ kind: `question`, title: `Q` })),
            hold(`test:condition`, () => ({ kind: `condition`, title: `C` })),
        ];
        const { say, dismissReceipt } = useNotifications();
        say(`R`);
        expect(titles()).toEqual([`R`, `C`, `Q`]);
        dismissReceipt();
        for (const stop of stops) {
            stop();
        }
    });
});
