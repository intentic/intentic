// Point mode's questions on the view socket: each answered under its own id, whatever order the answers come in, and
// never waited on for good when no answer comes.
import type { BrowserViewClientMessage } from "@intentic/sandbox-contract/browser-wire";
import { viewAsks } from "./viewAsks";

const PICTURE = { width: 1280, height: 800 };

const asked = () => {
    const sent: BrowserViewClientMessage[] = [];
    return { sent, asks: viewAsks((message) => sent.push(message)) };
};

test(`an inspection asks in the picture's pixels and is answered under its own id`, async () => {
    const { sent, asks } = asked();
    const first = asks.view.inspect(10, 20, PICTURE);
    const second = asks.view.inspect(30, 40, PICTURE);
    expect(sent).toEqual([
        { type: `inspect`, id: 1, x: 10, y: 20, picture: PICTURE },
        { type: `inspect`, id: 2, x: 30, y: 40, picture: PICTURE },
    ]);
    const bounds = { x: 1, y: 2, width: 3, height: 4 };
    expect(asks.answer({ type: `inspected`, id: 2, url: `https://b.test/`, title: `B`, viewport: PICTURE })).toBe(true);
    expect(asks.answer({ type: `inspected`, id: 1, url: `https://a.test/`, title: `A`, viewport: PICTURE, element: { tag: `a`, selector: `a`, locator: `x`, bounds } })).toBe(true);
    expect(await first).toEqual({ url: `https://a.test/`, title: `A`, viewport: PICTURE, element: { tag: `a`, selector: `a`, locator: `x`, bounds } });
    expect(await second).toEqual({ url: `https://b.test/`, title: `B`, viewport: PICTURE, element: undefined });
});

test(`a still arrives as bytes of its own type; one not taken is none`, async () => {
    const { asks } = asked();
    const taken = asks.view.capture({ x: 0, y: 0, width: 2, height: 2 }, PICTURE);
    const missing = asks.view.capture({ x: 0, y: 0, width: 2, height: 2 }, PICTURE);
    asks.answer({ type: `captured`, id: 1, mime: `image/png`, data: btoa(`\x89PNG`) });
    asks.answer({ type: `captured`, id: 2 });
    const blob = await taken;
    expect(blob?.type).toBe(`image/png`);
    expect(new Uint8Array((await blob?.arrayBuffer()) ?? new ArrayBuffer(0))).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    expect(await missing).toBeUndefined();
});

test(`messages that answer nothing asked are left to the view, and a malformed answer settles nothing`, async () => {
    const { asks } = asked();
    const open = asks.view.inspect(1, 1, PICTURE);
    expect(asks.answer({ type: `cursor`, cursor: `pointer` })).toBe(false);
    expect(asks.answer({ type: `inspected`, id: 1, url: 5 })).toBe(false);
    asks.cancel();
    expect(await open).toBeUndefined();
});

test(`an answer that never comes settles as none`, async () => {
    jest.useFakeTimers();
    try {
        const { asks } = asked();
        const open = asks.view.inspect(1, 1, PICTURE);
        jest.advanceTimersByTime(5_000);
        expect(await open).toBeUndefined();
        // Too late: nothing is waiting under that id any more.
        expect(asks.answer({ type: `inspected`, id: 1, url: ``, title: ``, viewport: PICTURE })).toBe(true);
    } finally {
        jest.useRealTimers();
    }
});
