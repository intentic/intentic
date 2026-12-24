import "@intentic/testing/dom";
import { effectScope, nextTick, ref } from "vue";

// Pins when the pane moves its own scroller: to the newest message when another transcript comes on screen or a strip
// shows the turns it withheld, and after every row it follows. Whether the reader scrolled up, which decides if a
// follow moves anything, is the scroller's own rule (useStickToBottom), stood in for here.
const pin = jest.fn();
const follow = jest.fn();
jest.doMock("../../../transcript/useStickToBottom", () => ({ useStickToBottom: () => ({ pin, follow }), TRANSCRIPT_HOLD: Symbol(`transcriptHold`) }));
const { usePaneScroll } = await import("../paneScroll");

it(`starts another chat or a strip's shown turns at the newest message, and only follows new rows and a turn's edges`, async () => {
    const [conversationId, bare, messageCount, streaming] = [ref(`c1`), ref(false), ref(0), ref(false)];
    effectScope().run(() =>
        usePaneScroll({
            scroller: ref(null),
            content: ref(null),
            streaming,
            grow: jest.fn(),
            conversationId: () => conversationId.value,
            bare: () => bare.value,
            messageCount: () => messageCount.value,
        }),
    );
    const moved = async (change: () => void): Promise<[pins: number, follows: number]> => {
        pin.mockClear();
        follow.mockClear();
        change();
        await nextTick();
        return [pin.mock.calls.length, follow.mock.calls.length];
    };
    expect(await moved(() => (conversationId.value = `c2`))).toEqual([1, 0]);
    expect(await moved(() => (bare.value = true))).toEqual([0, 0]);
    expect(await moved(() => (bare.value = false))).toEqual([1, 0]);
    expect(await moved(() => (messageCount.value = 2))).toEqual([0, 1]);
    expect(await moved(() => (streaming.value = true))).toEqual([0, 1]);
});
