import { createConnection } from "node:net";
import { type Event, type Happened, Log, type Target } from "./target.js";

/* A window over the whole of an X display, which needs neither a window manager nor a library: seven requests of the core
   protocol, and the events of a mouse. */

const CREATE_WINDOW = 1;
const CHANGE_ATTRIBUTES = 2;
const MAP_WINDOW = 8;
const CLEAR_AREA = 61;
const DESTROY_WINDOW = 4;
const SET_INPUT_FOCUS = 42;
const GET_INPUT_FOCUS = 43;
const KEY_PRESS = 2;
const TO_PARENT = 2;
const COPY_FROM_PARENT = 0;
const INPUT_OUTPUT = 1;
const BACK_PIXEL = 0x2;
const OVERRIDE_REDIRECT = 0x200;
const EVENT_MASK = 0x800;
const BUTTONS_KEYS_AND_MOTION = 0x1 | 0x4 | 0x8 | 0x40;
// X calls the wheel's four ways buttons, and has Linux's numbers for none.
const BUTTON: Readonly<Record<number, number>> = { 1: 0x110, 2: 0x112, 3: 0x111 };
const WHEEL: Readonly<Record<number, { readonly sideways: boolean; readonly by: number }>> = {
    4: { sideways: false, by: -15 },
    5: { sideways: false, by: 15 },
    6: { sideways: true, by: -15 },
    7: { sideways: true, by: 15 },
};

export const x11Target = async (env: NodeJS.ProcessEnv): Promise<Target> => {
    const display = /:(\d+)/.exec(env["DISPLAY"] ?? "")?.[1];
    if (display === undefined) {
        throw new Error("No screen: neither WAYLAND_DISPLAY nor DISPLAY names one.");
    }
    const socket = createConnection(`/tmp/.X11-unix/X${display}`);
    await new Promise<void>((resolve, reject) => {
        socket.once("connect", resolve);
        socket.once("error", reject);
    });
    const log = new Log();
    let held: Buffer = Buffer.alloc(0);
    let setUp: ((said: Buffer) => void) | undefined;
    const replies: (() => void)[] = [];
    const take = (): void => {
        if (setUp !== undefined) {
            if (held.length >= 8 && held.length >= 8 + held.readUInt16LE(6) * 4) {
                const all = held.subarray(0, 8 + held.readUInt16LE(6) * 4);
                held = held.subarray(all.length);
                setUp(all);
                setUp = undefined;
            }
            return;
        }
        while (held.length >= 32) {
            const kind = held[0]! & 0x7f;
            const size = kind === 1 ? 32 + held.readUInt32LE(4) * 4 : 32;
            if (held.length < size) {
                return;
            }
            const said = held.subarray(0, size);
            held = held.subarray(size);
            if (kind === 0) {
                throw new Error(`The X server refused a request (error ${said[1]}).`);
            }
            if (kind === 1) {
                replies.shift()?.();
            } else {
                heard(kind, said);
            }
        }
    };
    let answerMs: number | undefined;
    let repaint = (): void => undefined;
    const heard = (kind: number, said: Buffer): void => {
        const at = { x: said.readInt16LE(20), y: said.readInt16LE(22), at: performance.now(), over: said.readUInt32LE(12) };
        const add = (what: Happened, more: Partial<Event> = {}): void => log.add({ what, ...at, ...more });
        const wheel = WHEEL[said[1]!];
        if (kind === 6) {
            add("move");
        } else if (kind === 4 && wheel !== undefined) {
            add("scroll", { ...wheel, notches: Math.sign(wheel.by) });
        } else if (wheel === undefined && (kind === 4 || kind === 5)) {
            add(kind === 4 ? "press" : "release", { which: BUTTON[said[1]!] ?? said[1]!, ...(kind === 4 ? { holding: said.readUInt16LE(28) } : {}) });
        } else if (kind === KEY_PRESS) {
            add("key", { which: said[1]! });
        }
        if ((kind === KEY_PRESS || (kind === 4 && wheel === undefined)) && answerMs !== undefined) {
            setTimeout(repaint, answerMs);
        }
    };
    socket.on("data", (chunk: Buffer) => {
        held = Buffer.concat([held, chunk]);
        take();
    });

    const hello = Buffer.alloc(12);
    hello.write("l");
    hello.writeUInt16LE(11, 2);
    const setup = await new Promise<Buffer>((resolve) => {
        setUp = resolve;
        socket.write(hello);
    });
    if (setup[0] !== 1) {
        throw new Error("The X server lets this program in only with a cookie. Start it with -ac.");
    }
    const ids = setup.readUInt32LE(12);
    const root = 40 + Math.ceil(setup.readUInt16LE(24) / 4) * 4 + setup[29]! * 8;
    const size = { width: setup.readUInt16LE(root + 20), height: setup.readUInt16LE(root + 22) };
    const request = (code: number, detail: number, words: readonly number[]): void => {
        const out = Buffer.alloc(4 + words.length * 4);
        out[0] = code;
        out[1] = detail;
        out.writeUInt16LE(words.length + 1, 2);
        for (const [index, word] of words.entries()) {
            out.writeUInt32LE(word >>> 0, 4 + index * 4);
        }
        socket.write(out);
    };
    const window = ids + 1;
    const pair = (low: number, high: number): number => ((high << 16) | low) >>> 0;
    let controls = 0;
    const shades = [0x202020, 0x606060];
    let shade = 0;
    const rootWindow = setup.readUInt32LE(root);
    const show = (id: number, x: number, y: number, width: number, height: number, colour: number): void => {
        request(CREATE_WINDOW, COPY_FROM_PARENT, [
            id,
            rootWindow,
            pair(x, y),
            pair(width, height),
            pair(0, INPUT_OUTPUT),
            COPY_FROM_PARENT,
            BACK_PIXEL | OVERRIDE_REDIRECT | EVENT_MASK,
            colour,
            1,
            BUTTONS_KEYS_AND_MOTION,
        ]);
        request(MAP_WINDOW, 0, [id]);
    };
    show(window, 0, 0, size.width, size.height, shades[0]!);
    request(SET_INPUT_FOCUS, TO_PARENT, [window, 0]);
    repaint = () => {
        shade = 1 - shade;
        request(CHANGE_ATTRIBUTES, 0, [window, BACK_PIXEL, shades[shade]!]);
        request(CLEAR_AREA, 0, [window, 0, 0]);
    };
    // The server answers in order, so its answer comes behind every event from before it.
    const caughtUp = async (): Promise<void> =>
        await new Promise<void>((resolve) => {
            replies.push(resolve);
            request(GET_INPUT_FOCUS, 0, []);
        });
    await caughtUp();
    return {
        screens: [{ name: `:${display}`, x: 0, y: 0, ...size }],
        get events() {
            return log.events;
        },
        clear: () => log.clear(),
        until: async (wanted, withinMs) => await log.until(wanted, withinMs),
        caughtUp,
        answers: (afterMs) => {
            answerMs = afterMs;
        },
        wholeNotches: true,
        control: async (at, side) => {
            controls += 1;
            const id = window + controls;
            show(id, Math.round(at.x), Math.round(at.y), side, side, 0xffffff);
            await caughtUp();
            return { on: ({ over }) => over === id, gone: () => request(DESTROY_WINDOW, 0, [id]) };
        },
        close: () => void socket.destroy(),
    };
};
