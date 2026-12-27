import { randomBytes } from "node:crypto";
import { BLOCK_BYTES, frameOpener, frameSealer, StreamBrokenError, streamKey, streamSalt } from "./frames.js";

// The sealed stream by itself: what one side frames the other reads whole, and nothing a relay does to it goes unnoticed.

const session = randomBytes(32);

const sealed = (bodies: readonly Uint8Array[], answering = "a"): { readonly salt: Buffer; readonly frames: Buffer[] } => {
    const salt = streamSalt();
    const sealer = frameSealer(streamKey(session, salt, answering));
    return { salt, frames: [...bodies.map((body) => sealer.frame(body)), sealer.last()] };
};

// Fed in pieces that fit no frame, as a network hands them over.
const opened = (bytes: Buffer, answering = "a", piece = 777): Buffer => {
    const opener = frameOpener((salt) => streamKey(session, salt, answering));
    const bodies: Buffer[] = [];
    for (let at = 0; at < bytes.length; at += piece) {
        bodies.push(...opener.push(bytes.subarray(at, at + piece)));
    }
    opener.end();
    return Buffer.concat(bodies);
};

const brokenAs = (work: () => unknown): string | undefined => {
    try {
        work();
        return undefined;
    } catch (error) {
        return error instanceof StreamBrokenError ? error.how : String(error);
    }
};

test("what is framed is read back whole, compressed or not", () => {
    const text = Buffer.from("the same line again\n".repeat(20_000));
    const noise = randomBytes(BLOCK_BYTES);
    const { salt, frames } = sealed([text, noise, Buffer.from("x")]);
    expect(opened(Buffer.concat([salt, ...frames]), "a", 65_536).equals(Buffer.concat([text, noise, Buffer.from("x")]))).toBe(true);
    // The text went small, the noise as it is.
    expect(frames[0]?.length).toBeLessThan(text.length / 20);
    expect(frames[1]?.length).toBe(noise.length + 21);
});

test("a changed, cut, moved, repeated or left out frame is refused, and so is an answer to another ask", () => {
    const { salt, frames } = sealed([randomBytes(900), randomBytes(900), randomBytes(900)]);
    const [a, b, c, last] = frames as [Buffer, Buffer, Buffer, Buffer];
    const whole = [salt, a, b, c, last];
    const changed = Buffer.concat(whole);
    changed[500] = (changed[500] ?? 0) ^ 1;
    expect(brokenAs(() => opened(changed))).toBe("forged");
    expect(brokenAs(() => opened(Buffer.concat([salt, b, a, c, last])))).toBe("forged");
    expect(brokenAs(() => opened(Buffer.concat([salt, a, a, b, c, last])))).toBe("forged");
    expect(brokenAs(() => opened(Buffer.concat([salt, a, c, last])))).toBe("forged");
    // Cut at a frame's edge, where nothing about the frames themselves is wrong.
    expect(brokenAs(() => opened(Buffer.concat([salt, a, b, c])))).toBe("cut");
    expect(brokenAs(() => opened(Buffer.concat(whole).subarray(0, 1500)))).toBe("cut");
    expect(brokenAs(() => opened(Buffer.concat([salt, a, last])))).toBe("forged");
    expect(brokenAs(() => opened(Buffer.concat([...whole, a])))).toBe("forged");
    expect(brokenAs(() => opened(Buffer.concat(whole), "b"))).toBe("forged");
});
