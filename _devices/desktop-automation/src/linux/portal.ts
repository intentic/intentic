import { readFile, rm } from "node:fs/promises";
import { errorMessage } from "@intentic/base/errors";
import { writeFileAtomic } from "@intentic/base/fs";
import { parseJsonWith } from "@intentic/base/json";
import { z } from "zod";
import { DesktopError, type MouseButton, type Point } from "../types.js";
import { type DBusConnection, openSessionBus, sessionBusPath, Variant } from "./dbus.js";
import { type DBusScalar, type DBusValue, isDict, isList, isNumber, isText } from "./dbus-wire.js";

/* KEYBOARD AND POINTER THROUGH THE REMOTE DESKTOP PORTAL (2026-12-04). GNOME and KDE under Wayland let no program
   synthesise input on its own: Mutter has no virtual-keyboard protocol (so wtype gets nowhere), and ydotool needs root's
   /dev/uinput. What both implement is xdg-desktop-portal's org.freedesktop.portal.RemoteDesktop, which asks the person
   once, on their screen, and then takes keysyms, pointer motion, buttons and scroll for as long as the D-Bus connection
   that asked stays open. So one session is held per session bus for the agent's life (dbus.ts), with a monitor stream
   from ScreenCast.SelectSources on the same session, since an absolute pointer position is only accepted relative to a
   stream.

   The person's yes is kept as the portal's restore token (persist_mode 2, "until revoked"), in a file the caller names
   (the machine agent's state directory), so a restarted agent starts its session again without the dialog. A session
   is closed after five idle minutes, which takes GNOME's sharing indicator off the top bar; the next action restores it
   from the token. A session the person stops (GNOME's indicator, KDE's tray icon) forgets the token: the next attempt
   asks again, after a minute in which the agent is told to ask the person in chat first. One the screen lock ended
   keeps it, and nothing is started behind the lock screen. */

const PORTAL = { destination: "org.freedesktop.portal.Desktop", path: "/org/freedesktop/portal/desktop" } as const;
const REMOTE_DESKTOP = "org.freedesktop.portal.RemoteDesktop";
const SCREEN_CAST = "org.freedesktop.portal.ScreenCast";
const REQUEST = "org.freedesktop.portal.Request";
const SESSION = "org.freedesktop.portal.Session";

const KEYBOARD = 1;
const POINTER = 2;
const MONITOR = 1;
const PERSIST_UNTIL_REVOKED = 2;

// How long the person is given to answer the dialog before it is taken down again.
const CONSENT_WAIT_MS = 120_000;
// Every other request answers at once.
const STEP_WAIT_MS = 15_000;
const IDLE_MS = 5 * 60_000;
// After a no, or a stopped session: how long nothing asks on the person's screen again.
const HOLD_BACK_MS = 60_000;
// A desktop found without the portal is looked at again after this long: one may start it later.
const RECHECK_MS = 60_000;

// evdev's BTN_LEFT, BTN_RIGHT, BTN_MIDDLE.
const BUTTON = { left: 0x110, right: 0x111, middle: 0x112 } satisfies Record<MouseButton, number>;

export interface PortalStream {
    // The PipeWire node id, which is how a pointer call names its stream.
    readonly node: number;
    // Where the monitor sits in the compositor's layout, and its size there.
    readonly position: Point;
    readonly size: { readonly width: number; readonly height: number } | undefined;
}

// A position in one stream, as NotifyPointerMotionAbsolute takes it.
export interface StreamPosition {
    readonly node: number;
    readonly x: number;
    readonly y: number;
}

// GNOME reads a stream position in the monitor's own pixels; KDE, and the portal's spec, in layout (logical) pixels.
export type StreamUnits = "physical" | "logical";

const pair = (value: DBusValue | undefined): [number, number] | undefined => {
    const [first, second] = isList(value) ? value : [];
    return isNumber(first) && isNumber(second) ? [first, second] : undefined;
};

// Start's `streams`, a(ua{sv}), as the monitors the person shared.
const parseStreams = (value: DBusValue | undefined): PortalStream[] =>
    (isList(value) ? value : []).flatMap((stream) => {
        const [node, properties] = isList(stream) ? stream : [];
        if (!isNumber(node)) {
            return [];
        }
        const listed = isDict(properties) ? properties : new Map<DBusScalar, DBusValue>();
        const [x, y] = pair(listed.get("position")) ?? [0, 0];
        const size = pair(listed.get("size"));
        return [{ node, position: { x, y }, size: size === undefined ? undefined : { width: size[0], height: size[1] } }];
    });

/* A desktop pixel (a screenshot's) as a position in one shared stream. The screenshot is in the screen's own pixels,
   the streams are placed in layout pixels from the layout's (0,0): the ratio between them is the display scale, read as
   the smaller of the two edges' ratios, since a display left unshared can only make the streams look smaller than the
   screen, never larger. A stream that does not say its size is taken to be the whole screen. */
export const streamPoint = (
    at: Point,
    streams: readonly PortalStream[],
    screen: { readonly width: number; readonly height: number },
    units: StreamUnits,
): StreamPosition => {
    const placed = streams.map((stream) => ({ node: stream.node, position: stream.position, size: stream.size ?? screen }));
    if (placed.length === 0) {
        throw new DesktopError("The Remote Desktop session shares no display, so the pointer has nowhere to go. Stop it from the desktop's sharing indicator and try again.");
    }
    const right = Math.max(...placed.map((stream) => stream.position.x + stream.size.width));
    const bottom = Math.max(...placed.map((stream) => stream.position.y + stream.size.height));
    const scale = right > 0 && bottom > 0 ? Math.min(screen.width / right, screen.height / bottom) : 1;
    const logical = { x: at.x / scale, y: at.y / scale };
    const inside = placed.find(
        (stream) =>
            logical.x >= stream.position.x &&
            logical.x < stream.position.x + stream.size.width &&
            logical.y >= stream.position.y &&
            logical.y < stream.position.y + stream.size.height,
    );
    if (inside === undefined) {
        throw new DesktopError(
            `(${at.x}, ${at.y}) is on a display the person did not share when they allowed control, so the pointer cannot reach it.`,
        );
    }
    const per = units === "physical" ? scale : 1;
    return { node: inside.node, x: (logical.x - inside.position.x) * per, y: (logical.y - inside.position.y) * per };
};

let tokens = 0;
const nextToken = (): string => `intentic_${process.pid}_${++tokens}`;

// The object path a request made with `token` answers on, built from the caller's bus name (":1.42" reads "1_42").
const requestPath = (uniqueName: string, token: string): string =>
    `/org/freedesktop/portal/desktop/request/${uniqueName.replace(/^:/, "").replaceAll(".", "_")}/${token}`;

export interface Answer {
    // 0 the request was granted, 1 the person said no, 2 it ended some other way.
    readonly code: number;
    readonly results: Map<DBusScalar, DBusValue>;
}

export class Unanswered extends Error {}

export interface PortalRequest {
    readonly interface: string;
    readonly member: string;
    readonly signature: string;
    readonly body: (token: string) => DBusValue[];
}

/* One portal method that answers through a Request object: the answer comes as that object's Response signal, so it is
   listened for before the call, on the path the portal will use. A portal older than 0.9 names its own path in the
   reply, and that one is listened to as well. A request still open at `waitMs` is closed, which takes its dialog down. */
export const request = async (bus: Pick<DBusConnection, "uniqueName" | "call" | "subscribe" | "notify" | "ended">, call: PortalRequest, waitMs: number): Promise<Answer> => {
    const token = nextToken();
    let answer: (value: Answer) => void = () => undefined;
    const answered = new Promise<Answer>((resolve) => {
        answer = resolve;
    });
    const listen = async (path: string): Promise<() => void> =>
        await bus.subscribe({ interface: REQUEST, member: "Response", path }, ([code, results]) =>
            answer({ code: isNumber(code) ? code : 2, results: isDict(results) ? results : new Map() }),
        );
    const stops = [await listen(requestPath(bus.uniqueName, token))];
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const [handle] = await bus.call({ ...PORTAL, interface: call.interface, member: call.member, signature: call.signature, body: call.body(token) });
        if (isText(handle) && handle !== requestPath(bus.uniqueName, token)) {
            stops.push(await listen(handle));
        }
        const late = new Promise<"late">((resolve) => {
            timer = setTimeout(() => resolve("late"), waitMs);
        });
        const outcome = await Promise.race([answered, late, bus.ended]);
        if (outcome === "late") {
            if (isText(handle)) {
                bus.notify({ destination: PORTAL.destination, path: handle, interface: REQUEST, member: "Close" });
            }
            throw new Unanswered(`${call.member} got no answer within ${Math.round(waitMs / 1_000)}s.`);
        }
        if (outcome instanceof Error) {
            throw outcome;
        }
        return outcome;
    } finally {
        clearTimeout(timer);
        for (const stop of stops) {
            stop();
        }
    }
};

export const text = (value: string): Variant => new Variant("s", value);
const uint = (value: number): Variant => new Variant("u", value);

const TokenFileSchema = z.object({ restoreToken: z.string().min(1) });

// Where the person's yes is kept between agent runs: a file of the caller's, or only this process's memory.
class TokenStore {
    #memory: string | undefined;
    file: string | undefined;

    constructor(file: string | undefined) {
        this.file = file;
    }

    async read(): Promise<string | undefined> {
        if (this.file === undefined) {
            return this.#memory;
        }
        // no file yet, or one this code cannot read, is a session that asks again
        const saved = await readFile(this.file, "utf8").catch(() => "");
        return parseJsonWith(saved, TokenFileSchema)?.restoreToken;
    }

    async write(token: string | undefined): Promise<void> {
        this.#memory = token;
        if (this.file === undefined) {
            return;
        }
        if (token === undefined) {
            await rm(this.file, { force: true });
            return;
        }
        await writeFileAtomic(this.file, `${JSON.stringify({ restoreToken: token })}\n`, 0o600);
    }
}

interface Grant {
    readonly bus: DBusConnection;
    readonly session: string;
    readonly streams: readonly PortalStream[];
    readonly devices: number;
    readonly stopListening: () => void;
    // This process closed it (idle, or a failed call), so its Closed signal is no news.
    closing: boolean;
    // The desktop or the person closed it.
    ended: boolean;
}

const declined = (): string =>
    "The person at this computer said no to letting the agent use its keyboard and pointer (the Remote Desktop dialog). Ask them in chat whether they will allow it; nothing asks on their screen again for a minute.";

// GNOME's dialog has "Allow Remote Interaction" off until the person switches it on: Share alone shares only the screen.
const noInteraction = (): string =>
    "The person at this computer answered the Remote Desktop dialog with \"Allow Remote Interaction\" switched off, which lets the agent use neither the keyboard nor the pointer. Ask them in chat to allow it with that switch on; nothing asks on their screen again for a minute.";

const revoked = (): string =>
    "The person at this computer stopped the agent's control of its keyboard and pointer (or the desktop ended it). Ask them in chat before trying again; the next attempt after a minute asks them on screen.";

const unanswered = (): string =>
    `Nobody answered the Remote Desktop dialog on this computer's screen within ${CONSENT_WAIT_MS / 60_000} minutes, so it was taken down. Ask the person to be at the computer, then try again: it asks once and remembers their answer.`;

const lockedOut = (): string =>
    "The screen of this computer locked, which ended the agent's control of its keyboard and pointer. It comes back without asking once the person unlocks it; until then nothing typed or clicked reaches the desktop.";

// GNOME answers on org.gnome.ScreenSaver, KDE on org.freedesktop.ScreenSaver.
const SAVERS = [
    { destination: "org.gnome.ScreenSaver", path: "/org/gnome/ScreenSaver", interface: "org.gnome.ScreenSaver" },
    { destination: "org.freedesktop.ScreenSaver", path: "/org/freedesktop/ScreenSaver", interface: "org.freedesktop.ScreenSaver" },
] as const;

// What the lock's question needs of a session bus, so a test can stand in for one.
export type LockBus = Pick<DBusConnection, "closed" | "call" | "subscribe" | "onClose">;

// Whether the screen is locked now.
const screenLocked = async (bus: LockBus): Promise<boolean> => {
    for (const saver of SAVERS) {
        // a desktop without this screen saver interface is asked through the next one
        const [active] = await bus.call({ ...saver, member: "GetActive", timeoutMs: 2_000 }).catch(() => []);
        if (active === true) {
            return true;
        }
    }
    return false;
};

// How long after a session's end the lock is waited for: the desktop does not promise which it reports first.
export const LOCK_WAIT_MS = 1_500;

// Whether the screen locks within a moment of a session's end, or the bus went away (a logout): either way the end was not
// the person's answer. (2026-12-07) Heard as the saver's ActiveChanged signal, where it was asked six times 250 ms apart.
export const screenLocks = async (bus: LockBus): Promise<boolean> => {
    if (bus.closed) {
        return true;
    }
    return await new Promise<boolean>((resolve) => {
        let done = false;
        const stops: (() => void)[] = [];
        const finish = (locked: boolean): void => {
            if (done) {
                return;
            }
            done = true;
            clearTimeout(timer);
            for (const stop of stops) {
                stop();
            }
            resolve(locked);
        };
        const timer = setTimeout(() => finish(false), LOCK_WAIT_MS);
        bus.onClose(() => finish(true));
        // Subscribed before the question is asked, so a lock between the two is heard rather than missed.
        for (const saver of SAVERS) {
            void bus.subscribe({ interface: saver.interface, member: "ActiveChanged" }, ([active]) => active === true && finish(true)).then(
                (stop) => (done ? stop() : stops.push(stop)),
                // a bus that will not deliver this saver's signal still answers the question below
                () => undefined,
            );
        }
        void screenLocked(bus).then((locked) => locked && finish(true));
    });
};

/* The portal session of one session bus: opened at the first input, asked for once, held until idle, stopped, or the
   bus goes away (a logout). Every action waits for its own reply, so they reach the compositor in order. */
export class RemoteDesktop {
    readonly #env: NodeJS.ProcessEnv;
    readonly #tokens: TokenStore;
    #bus: Promise<DBusConnection> | undefined;
    #grant: Promise<Grant> | undefined;
    #availability: { readonly reason: string | undefined; readonly at: number } | undefined;
    #heldBack: { readonly until: number; readonly why: string } | undefined;
    #idle: ReturnType<typeof setTimeout> | undefined;
    #ending: Promise<void> | undefined;

    constructor(env: NodeJS.ProcessEnv, tokenFile: string | undefined) {
        this.#env = env;
        this.#tokens = new TokenStore(tokenFile);
    }

    useTokenFile(file: string | undefined): void {
        this.#tokens.file ??= file;
    }

    get #units(): StreamUnits {
        return (this.#env["XDG_CURRENT_DESKTOP"] ?? "").toUpperCase().includes("GNOME") ? "physical" : "logical";
    }

    async #connection(): Promise<DBusConnection> {
        this.#bus ??= openSessionBus(this.#env).then((bus) => {
            bus.onClose(() => {
                this.#bus = undefined;
                this.#grant = undefined;
                this.#availability = undefined;
            });
            return bus;
        });
        try {
            return await this.#bus;
        } catch (error) {
            this.#bus = undefined;
            throw error;
        }
    }

    // Why input cannot go through the portal on this desktop, or undefined when it can.
    async unavailable(): Promise<string | undefined> {
        const known = this.#availability;
        if (known !== undefined && (known.reason === undefined || Date.now() - known.at < RECHECK_MS)) {
            return known.reason;
        }
        const reason = await this.#probe();
        this.#availability = { reason, at: Date.now() };
        return reason;
    }

    async #probe(): Promise<string | undefined> {
        let bus: DBusConnection;
        try {
            bus = await this.#connection();
        } catch (error) {
            return `this agent reaches no session bus to ask its Remote Desktop portal on (${errorMessage(error)})`;
        }
        try {
            const [types] = await bus.call({
                ...PORTAL,
                interface: "org.freedesktop.DBus.Properties",
                member: "Get",
                signature: "ss",
                body: [REMOTE_DESKTOP, "AvailableDeviceTypes"],
            });
            const both = KEYBOARD | POINTER;
            return isNumber(types) && (types & both) === both ? undefined : "its Remote Desktop portal offers no keyboard and pointer";
        } catch (error) {
            return `it has no Remote Desktop portal (${errorMessage(error)})`;
        }
    }

    async #session(): Promise<Grant> {
        // Whether the last session's end forgets the person's yes is decided before another session may start from it.
        await this.#ending;
        if (this.#grant === undefined) {
            const held = this.#heldBack;
            if (held !== undefined && Date.now() < held.until) {
                throw new DesktopError(held.why);
            }
            const starting = this.#start();
            this.#grant = starting;
            starting.catch(() => {
                if (this.#grant === starting) {
                    this.#grant = undefined;
                }
            });
        }
        const grant = await this.#grant;
        clearTimeout(this.#idle);
        this.#idle = setTimeout(() => this.#close(grant), IDLE_MS);
        this.#idle.unref();
        return grant;
    }

    async #start(): Promise<Grant> {
        const bus = await this.#connection();
        // A session started behind the lock screen would type into it, so none is asked for until the person unlocks.
        if (await screenLocked(bus)) {
            throw new DesktopError(lockedOut());
        }
        const created = await request(
            bus,
            {
                interface: REMOTE_DESKTOP,
                member: "CreateSession",
                signature: "a{sv}",
                body: (handle) => [new Map([["handle_token", text(handle)], ["session_handle_token", text(nextToken())]])],
            },
            STEP_WAIT_MS,
        );
        const session = created.results.get("session_handle");
        if (created.code !== 0 || !isText(session)) {
            throw new DesktopError(`The Remote Desktop portal would not open a session (answer ${created.code}).`);
        }
        let grant: Grant | undefined;
        const stopListening = await bus.subscribe({ interface: SESSION, member: "Closed", path: session }, () => {
            if (grant !== undefined && !grant.closing) {
                grant.ended = true;
                this.#ending = this.#ended(grant);
            }
        });
        try {
            grant = await this.#ask(bus, session, stopListening);
            return grant;
        } catch (error) {
            stopListening();
            bus.notify({ destination: PORTAL.destination, path: session, interface: SESSION, member: "Close" });
            throw error;
        }
    }

    // Chooses the devices and a monitor, then starts: the one step that shows the dialog when no token restores it.
    async #ask(bus: DBusConnection, session: string, stopListening: () => void): Promise<Grant> {
        const restore = await this.#tokens.read();
        const devices = new Map<DBusScalar, DBusValue>([
            ["types", uint(KEYBOARD | POINTER)],
            ["persist_mode", uint(PERSIST_UNTIL_REVOKED)],
        ]);
        if (restore !== undefined) {
            devices.set("restore_token", text(restore));
        }
        const steps: [string, PortalRequest][] = [
            ["choose the devices", { interface: REMOTE_DESKTOP, member: "SelectDevices", signature: "oa{sv}", body: (handle) => [session, new Map([...devices, ["handle_token", text(handle)]])] }],
            [
                "choose a display",
                {
                    interface: SCREEN_CAST,
                    member: "SelectSources",
                    signature: "oa{sv}",
                    body: (handle) => [session, new Map([["handle_token", text(handle)], ["types", uint(MONITOR)], ["multiple", new Variant("b", true)]])],
                },
            ],
        ];
        for (const [what, step] of steps) {
            const answer = await request(bus, step, STEP_WAIT_MS);
            if (answer.code !== 0) {
                throw new DesktopError(`The Remote Desktop portal would not ${what} (answer ${answer.code}).`);
            }
        }
        let started: Answer;
        try {
            started = await request(bus, { interface: REMOTE_DESKTOP, member: "Start", signature: "osa{sv}", body: (handle) => [session, "", new Map([["handle_token", text(handle)]])] }, CONSENT_WAIT_MS);
        } catch (error) {
            throw error instanceof Unanswered ? new DesktopError(unanswered()) : error;
        }
        const granted = started.results.get("devices");
        const devicesGranted = isNumber(granted) ? granted : 0;
        if (started.code === 1 || (started.code === 0 && (devicesGranted & (KEYBOARD | POINTER)) === 0)) {
            const why = started.code === 1 ? declined() : noInteraction();
            this.#heldBack = { until: Date.now() + HOLD_BACK_MS, why };
            throw new DesktopError(why);
        }
        if (started.code !== 0) {
            throw new DesktopError(`The Remote Desktop portal ended the request without starting (answer ${started.code}).`);
        }
        // Each start answers the token for the next one (GNOME 46 gave the same one back each time), or none where the
        // person unticked "Remember This Selection".
        const token = started.results.get("restore_token");
        await this.#tokens.write(isText(token) && token !== "" ? token : undefined);
        return { bus, session, streams: parseStreams(started.results.get("streams")), devices: devicesGranted, stopListening, closing: false, ended: false };
    }

    /* A session closed by someone other than this process. GNOME closes every one as the screen locks (measured on
       GNOME 46, 2026-12-04), which is no answer from the person: the token stays, and the next action after they unlock
       starts again from it. Closed with the screen unlocked is the person stopping it: the token goes, and nothing asks
       again for a minute. The lock is looked at for a moment, since it may be reported just after the session ends. */
    async #ended(grant: Grant): Promise<void> {
        grant.stopListening();
        // a session that failed to start is no session to forget
        if (this.#grant !== undefined && (await this.#grant.catch(() => undefined)) === grant) {
            this.#grant = undefined;
        }
        if (await screenLocks(grant.bus)) {
            return;
        }
        this.#heldBack = { until: Date.now() + HOLD_BACK_MS, why: revoked() };
        await this.#tokens.write(undefined);
    }

    #close(grant: Grant): void {
        grant.closing = true;
        grant.stopListening();
        void this.#grant
            ?.then((current) => {
                if (current === grant) {
                    this.#grant = undefined;
                }
            })
            // a session that failed to start has already said so to the action that started it
            .catch(() => undefined);
        if (!grant.bus.closed) {
            grant.bus.notify({ destination: PORTAL.destination, path: grant.session, interface: SESSION, member: "Close" });
        }
    }

    async #notify(device: number, member: string, signature: string, body: (grant: Grant) => DBusValue[]): Promise<void> {
        const grant = await this.#session();
        if ((grant.devices & device) === 0) {
            throw new DesktopError(`The person allowed control without the ${device === KEYBOARD ? "keyboard" : "pointer"}. Ask them to allow it from the agent's next request.`);
        }
        // Worked out first: a point off every shared display is the caller's mistake, not the session's.
        const values = body(grant);
        try {
            await grant.bus.call({ ...PORTAL, interface: REMOTE_DESKTOP, member, signature, body: values });
        } catch (error) {
            if (grant.ended) {
                await this.#ending;
                throw new DesktopError(this.#heldBack !== undefined && Date.now() < this.#heldBack.until ? revoked() : lockedOut());
            }
            this.#close(grant);
            throw new DesktopError(`The desktop refused the input (${errorMessage(error)}). Try again: the next action opens a new session.`);
        }
    }

    // A key by its keysym, pressed or released; the compositor picks the key, and Shift or AltGr, of the person's layout.
    async keysym(keysym: number, pressed: boolean): Promise<void> {
        await this.#notify(KEYBOARD, "NotifyKeyboardKeysym", "oa{sv}iu", (grant) => [grant.session, new Map(), keysym, pressed ? 1 : 0]);
    }

    // Types a sequence of keysyms in FIFO pipelined batches (16 characters = 32 calls per round trip) over one session
    // bus connection: ~15–20x fewer round trips than awaiting every press and release one by one, while keeping order.
    async keysyms(keysyms: readonly number[]): Promise<void> {
        if (keysyms.length === 0) {
            return;
        }
        const grant = await this.#session();
        if ((grant.devices & KEYBOARD) === 0) {
            throw new DesktopError("The person allowed control without the keyboard. Ask them to allow it from the agent's next request.");
        }
        const BATCH = 16;
        const empty = new Map<DBusScalar, DBusValue>();
        try {
            for (let at = 0; at < keysyms.length; at += BATCH) {
                const end = Math.min(keysyms.length, at + BATCH);
                const calls: Promise<readonly DBusValue[]>[] = [];
                for (let i = at; i < end; i += 1) {
                    const sym = keysyms[i]!;
                    calls.push(
                        grant.bus.call({ ...PORTAL, interface: REMOTE_DESKTOP, member: "NotifyKeyboardKeysym", signature: "oa{sv}iu", body: [grant.session, empty, sym, 1] }),
                        grant.bus.call({ ...PORTAL, interface: REMOTE_DESKTOP, member: "NotifyKeyboardKeysym", signature: "oa{sv}iu", body: [grant.session, empty, sym, 0] }),
                    );
                }
                await Promise.all(calls);
            }
        } catch (error) {
            if (grant.ended) {
                await this.#ending;
                throw new DesktopError(this.#heldBack !== undefined && Date.now() < this.#heldBack.until ? revoked() : lockedOut());
            }
            this.#close(grant);
            throw new DesktopError(`The desktop refused the input (${errorMessage(error)}). Try again: the next action opens a new session.`);
        }
    }

    // The pointer to a desktop pixel of a screen `screen` big (a screenshot's size).
    async motion(at: Point, screen: { readonly width: number; readonly height: number }): Promise<void> {
        await this.#notify(POINTER, "NotifyPointerMotionAbsolute", "oa{sv}udd", (grant) => {
            const target = streamPoint(at, grant.streams, screen, this.#units);
            return [grant.session, new Map(), target.node, target.x, target.y];
        });
    }

    async button(button: MouseButton, pressed: boolean): Promise<void> {
        await this.#notify(POINTER, "NotifyPointerButton", "oa{sv}iu", (grant) => [grant.session, new Map(), BUTTON[button], pressed ? 1 : 0]);
    }

    // Wheel notches: axis 0 is vertical (positive scrolls down), 1 horizontal (positive scrolls right).
    async scroll(axis: 0 | 1, steps: number): Promise<void> {
        await this.#notify(POINTER, "NotifyPointerAxisDiscrete", "oa{sv}ui", (grant) => [grant.session, new Map(), axis, steps]);
    }

    // As far as a touchpad scrolls, in the desktop's units. `finish` ends it there: nothing rolls on.
    async scrollSmoothly(axis: 0 | 1, far: number): Promise<void> {
        await this.#notify(POINTER, "NotifyPointerAxis", "oa{sv}dd", (grant) => [grant.session, new Map([["finish", new Variant("b", true)]]), axis === 1 ? far : 0, axis === 0 ? far : 0]);
    }

    // Ends the session and the connection; the token stays, so the next session needs no dialog.
    close(): void {
        clearTimeout(this.#idle);
        // a session that never started has nothing to close, and its failure reached its action
        void this.#grant?.then((grant) => this.#close(grant)).catch(() => undefined);
        this.#grant = undefined;
        // a bus that never connected has nothing to close, and its failure reached its action
        void this.#bus?.then((bus) => bus.close()).catch(() => undefined);
        this.#bus = undefined;
    }
}

// One per session bus, for the process's life: `desktop()` is asked for per tool call.
const desktops = new Map<string, RemoteDesktop>();

export const remoteDesktop = (env: NodeJS.ProcessEnv, tokenFile: string | undefined): RemoteDesktop => {
    const key = sessionBusPath(env) ?? "";
    const known = desktops.get(key);
    if (known !== undefined) {
        known.useTokenFile(tokenFile);
        return known;
    }
    const created = new RemoteDesktop(env, tokenFile);
    desktops.set(key, created);
    return created;
};

// Ends every session this process holds, for a short-lived caller that wants to exit.
export const closeRemoteDesktops = (): void => {
    for (const held of desktops.values()) {
        held.close();
    }
    desktops.clear();
};
