import { createHmac } from "node:crypto";
import { pollUntil } from "@intentic/base/async";
import { z } from "zod";
import type { Display } from "../browser/cast/display.js";
import { castdOf, configureCastd, stopCastd } from "../browser/media/castd.js";
import { answering, castAnswer, FAKE_KEY, fakeCastd, GEOMETRY_SCREEN } from "../browser/media/castd.testing.js";
import { DESKTOP_KEY } from "./agent-desktop.js";
import { desktopPicture } from "./desktop-media.js";

// The desktop's picture on castd: a read-only token until the view takes the desktop, and at each change of hands castd
// first ends the read-write sockets and refuses the read-write tokens minted before it, then the view gets its new one.

const DISPLAY: Display = { name: ":130", width: 1920, height: 1080 };
const WHOLE = { x: 0, y: 0, width: 1920, height: 1080, scale: 1 };

// Whether a token opens a read-only socket, once its MAC is checked the way castd checks it.
const readOnlyOf = (message: string): boolean => {
    const { token } = z.object({ token: z.string() }).parse(JSON.parse(message));
    const [payload = "", mac = ""] = token.split(".");
    const bytes = Buffer.from(payload, "base64url");
    expect(createHmac("sha256", FAKE_KEY).update(bytes).digest("base64url")).toBe(mac);
    return z.object({ ro: z.boolean() }).parse(JSON.parse(bytes.toString("utf8"))).ro;
};

describe("the desktop's picture on castd changing hands", () => {
    test("cuts off the read-write sockets before each new token, so a socket that drove cannot go on driving", async () => {
        const fake = fakeCastd();
        answering(fake, { ...GEOMETRY_SCREEN, crop: { x: 0, y: 0, w: 1920, h: 1080 }, resizable: false });
        fake.answers.set("POST /viewers/drop", castAnswer(200, `{"ok":true,"dropped":1}`));
        configureCastd(fake.deps);
        const sent: string[] = [];
        // What castd had been asked when each token went out.
        const askedAt: number[] = [];
        const send = (text: string): void => {
            sent.push(text);
            askedAt.push(fake.asked.filter((asked) => asked.path.startsWith("/viewers/drop")).length);
        };
        const { media } = await desktopPicture(DISPLAY, undefined, true, async () => WHOLE, send, () => false);
        expect(media).not.toBeUndefined();
        expect(readOnlyOf(sent[0] ?? "")).toBe(true);

        media?.hand(true);
        expect(await pollUntil(() => sent.length === 2, { intervalMs: 5, timeoutMs: 2_000 })).toBe(true);
        expect(readOnlyOf(sent[1] ?? "")).toBe(false);
        media?.hand(false);
        expect(await pollUntil(() => sent.length === 3, { intervalMs: 5, timeoutMs: 2_000 })).toBe(true);
        expect(readOnlyOf(sent[2] ?? "")).toBe(true);
        // Each token after a change of hands went out once castd had cut the read-write sockets.
        expect(askedAt).toEqual([0, 1, 2]);
        const drops = fake.asked.filter((asked) => asked.path.startsWith("/viewers/drop"));
        expect(drops.every((asked) => asked.path.includes("read_write=1"))).toBe(true);
        media?.stop();
        stopCastd(DESKTOP_KEY);
    });
});

const PLACE = { x: 100, y: 50, width: 640, height: 480, scale: 1 };

describe("one window's castd, which ends with the last view of it", () => {
    test("is let go of when it never answers, rather than started again and again for a view that went to video", async () => {
        const fake = fakeCastd({ startMs: 50 });
        configureCastd(fake.deps);
        const { media } = await desktopPicture(DISPLAY, "0x2a", true, async () => PLACE, () => undefined, () => true);
        expect(media).toBeUndefined();
        expect(castdOf(`${DESKTOP_KEY}-window-0x2a`)).toBeUndefined();
        expect(fake.live.size).toBe(0);
    });

    test("outlives a view that closes while the next one waits for it", async () => {
        const fake = fakeCastd();
        answering(fake, { ...GEOMETRY_SCREEN, crop: { x: 100, y: 50, w: 640, h: 480 }, resizable: false });
        configureCastd(fake.deps);
        const key = `${DESKTOP_KEY}-window-0x2b`;
        const open = () => desktopPicture(DISPLAY, "0x2b", true, async () => PLACE, () => undefined, () => false);
        const { media: first } = await open();
        const castd = castdOf(key);
        expect(castd).not.toBeUndefined();
        let answers: (up: boolean) => void = () => undefined;
        const waiting = new Promise<boolean>((resolve) => {
            answers = resolve;
        });
        const ready = jest.spyOn(castd!, "ready").mockReturnValue(waiting);
        const second = open();
        expect(await pollUntil(() => ready.mock.calls.length === 1, { intervalMs: 1, timeoutMs: 2_000 })).toBe(true);
        first?.stop();
        answers(true);
        const { media } = await second;
        expect(castdOf(key)).toBe(castd);
        media?.stop();
        expect(castdOf(key)).toBeUndefined();
    });
});
