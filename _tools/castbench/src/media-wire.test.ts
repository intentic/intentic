import { MEDIA_HEADER_LEN, RTC_MESSAGE_MAX } from "@intentic/sandbox-contract/browser-wire";
import { chunkJoiner, mediaPayload, parseMediaHeader } from "./media-wire.js";

// Kind, flags (key and refine), id, captured ms, stripe top, index and count, then two bytes a peer's chunks use.
const HEADER = [1, 3, 1, 2, 3, 4, 0x0a, 0x0b, 0x0c, 0x0d, 1, 2, 2, 3, 0, 0];

it("reads the header big-endian, at a view's own offset, and nothing from a message too short for one", () => {
    const message = new Uint8Array([99, 99, ...HEADER, 9, 8]).subarray(2);
    expect(parseMediaHeader(message)).toEqual({ kind: 1, key: true, refine: true, id: 0x01020304, capturedMs: 0x0a0b0c0d, stripeTop: 0x0102, stripeIndex: 2, stripeCount: 3 });
    expect([...mediaPayload(message)]).toEqual([9, 8]);
    expect(parseMediaHeader(new Uint8Array(15))).toBeUndefined();
});

// A keyframe cut the way castd's cast-rtc/src/viewer.blood cuts it: its header on every chunk, with index and count.
describe("castd's video on a peer connection", () => {
    const slice = RTC_MESSAGE_MAX - MEDIA_HEADER_LEN;
    const payload = Uint8Array.from({ length: 2 * slice + 3 }, (_, at) => at % 251);
    const chunks = [0, 1, 2].map((index) => new Uint8Array([...HEADER.slice(0, 14), index, 3, ...payload.subarray(index * slice, (index + 1) * slice)]));

    it("joins a message's chunks back whole, and passes an uncut one through", () => {
        const join = chunkJoiner();
        const joined = chunks.map((chunk) => join(chunk));
        expect(joined.slice(0, 2)).toEqual([undefined, undefined]);
        expect(Buffer.from(joined[2] ?? []).equals(Buffer.from([...HEADER, ...payload]))).toBe(true);
        const small = new Uint8Array([...HEADER, 1]);
        expect(join(small)).toBe(small);
    });

    it("drops a message whose chunks came out of turn, and takes the next whole one", () => {
        const join = chunkJoiner();
        expect([chunks[0]!, chunks[2]!].map((chunk) => join(chunk))).toEqual([undefined, undefined]);
        expect(chunks.map((chunk) => join(chunk)?.byteLength)).toEqual([undefined, undefined, MEDIA_HEADER_LEN + payload.byteLength]);
    });
});
