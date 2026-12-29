import { Frames, framed } from "./wire.js";

test("frames come out as they went in, wherever the socket cuts them", () => {
    const sent = [framed({ say: "łó" }, "bytes"), framed({ say: "protocol" }), framed({ say: "asset" }, new Uint8Array([0, 255]))];
    const whole = Buffer.concat(sent);
    for (const piece of [1, 7, 64, whole.length]) {
        const frames = new Frames();
        const came = Array.from({ length: Math.ceil(whole.length / piece) }, (_, at) => [
            ...frames.take(whole.subarray(at * piece, (at + 1) * piece)),
        ]).flat();
        expect(came.map(({ line, bytes }) => [JSON.parse(line), bytes.toString("latin1")])).toEqual([
            [{ say: "łó" }, "bytes"],
            [{ say: "protocol" }, ""],
            [{ say: "asset" }, "\0\u00ff"],
        ]);
    }
});
