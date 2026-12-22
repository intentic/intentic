import { createHmac } from "node:crypto";
import { pollUntil } from "@intentic/base/async";
import { z } from "zod";
import type { Display } from "../browser/cast/display.js";
import { castdOf, configureCastd, stopCastd } from "../browser/media/castd.js";
import { answering, castAnswer, FAKE_KEY, fakeCastd, GEOMETRY_SCREEN } from "../browser/media/castd.testing.js";
import { DESKTOP_KEY } from "./agent-desktop.js";
import { startDesktopMedia } from "./desktop-media.js";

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
        let driving = false;
        const media = await startDesktopMedia(DISPLAY, undefined, WHOLE, send, () => driving);
        if ("refusal" in media) {
            throw new Error(media.refusal);
        }
        expect(readOnlyOf(sent[0] ?? "")).toBe(true);

        driving = true;
        media.changeHands("another view took control of the desktop");
        expect(await pollUntil(() => sent.length === 2, { intervalMs: 5, timeoutMs: 2_000 })).toBe(true);
        expect(readOnlyOf(sent[1] ?? "")).toBe(false);
        driving = false;
        media.changeHands("control of the desktop was handed back");
        expect(await pollUntil(() => sent.length === 3, { intervalMs: 5, timeoutMs: 2_000 })).toBe(true);
        expect(readOnlyOf(sent[2] ?? "")).toBe(true);
        // Each token after a change of hands went out once castd had cut the read-write sockets.
        expect(askedAt).toEqual([0, 1, 2]);
        const drops = fake.asked.filter((asked) => asked.path.startsWith("/viewers/drop"));
        expect(drops.every((asked) => asked.path.includes("read_write=1"))).toBe(true);
        media.stop();
        stopCastd(DESKTOP_KEY);
    });

    test("one window's castd ends with the last view of it, and is refused in words where there is no castd", async () => {
        const fake = fakeCastd();
        answering(fake, { ...GEOMETRY_SCREEN, crop: { x: 10, y: 10, w: 300, h: 100 }, resizable: false });
        configureCastd(fake.deps);
        const place = { x: 10, y: 10, width: 300, height: 100, scale: 1 };
        const views = await Promise.all([0, 1].map(() => startDesktopMedia(DISPLAY, "0x400024", place, () => undefined, () => false)));
        expect(fake.children).toHaveLength(1);
        for (const [index, view] of views.entries()) {
            expect(fake.live.size).toBe(1);
            if ("refusal" in view) {
                throw new Error(`view ${index}: ${view.refusal}`);
            }
            view.stop();
        }
        expect(fake.live.size).toBe(0);
        configureCastd(fakeCastd({ binary: () => undefined }).deps);
        expect(await startDesktopMedia(DISPLAY, undefined, WHOLE, () => undefined, () => false)).toMatchObject({ refusal: expect.stringContaining("castd") });
    });
});

const PLACE = { x: 100, y: 50, width: 640, height: 480, scale: 1 };

describe("one window's castd, which ends with the last view of it", () => {
    // The window's castd shown by one view, with the next one waiting on whether it answers.
    const waitedOn = async (only: string) => {
        const fake = fakeCastd();
        answering(fake, { ...GEOMETRY_SCREEN, crop: { x: 100, y: 50, w: 640, h: 480 }, resizable: false });
        configureCastd(fake.deps);
        const key = `${DESKTOP_KEY}-window-${only}`;
        const open = async () => {
            const view = await startDesktopMedia(DISPLAY, only, PLACE, () => undefined, () => false);
            return "refusal" in view ? undefined : view;
        };
        const first = await open();
        const castd = castdOf(key);
        expect(castd).not.toBeUndefined();
        const answer = Promise.withResolvers<boolean>();
        const waits = jest.spyOn(castd!, "comesUp").mockReturnValue(answer.promise);
        const second = open();
        expect(await pollUntil(() => waits.mock.calls.length === 1, { intervalMs: 1, timeoutMs: 2_000 })).toBe(true);
        return { first, second, castd, answer: answer.resolve, now: () => castdOf(key) };
    };

    test("is let go of by a view it never answered, which leaves it to the one showing it", async () => {
        const { first, second, castd, answer, now } = await waitedOn("0x2a");
        answer(false);
        expect(await second).toBeUndefined();
        expect(now()).toBe(castd);
        first?.stop();
        expect(now()).toBeUndefined();
    });

    test("outlives a view that closes while the next one waits for it", async () => {
        const { first, second, castd, answer, now } = await waitedOn("0x2b");
        first?.stop();
        answer(true);
        const view = await second;
        expect(now()).toBe(castd);
        view?.stop();
        expect(now()).toBeUndefined();
    });
});
