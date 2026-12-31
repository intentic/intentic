import { readFile } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import type { Pixels } from "../png.js";
import { environment } from "../run.js";
import type { SettleOutcome } from "../settle.js";
import type { ChangeWatch, MouseButton, Point, Rect, ScreenFrame, ScrollDirection } from "../types.js";
import {
    DAMAGE_REPORT_RAW_RECTANGLES,
    damageCreateRequest,
    damageDestroyRequest,
    damageQueryVersionRequest,
    decodeImagePixels,
    type DisplayAddress,
    type ExtensionInfo,
    fakeInputRequest,
    getGeometryRequest,
    getImageRequest,
    getInputFocusRequest,
    helloMessage,
    parseDamageEvent,
    parseDisplay,
    parseErrorPacket,
    parseExtensionReply,
    parseGeometryReply,
    parseSetupReply,
    queryExtensionRequest,
    readXAuthorityCookie,
    rectsIntersect,
    setupReplyLength,
    type X11Setup,
    type XAuthCookie,
    XTEST_BUTTON_PRESS,
    XTEST_BUTTON_RELEASE,
    XTEST_MOTION,
} from "./x11-wire.js";

/* DIRECT X11 OVER THE WIRE (no native modules, no helper binary, works inside a single-file bundle).
   One persistent connection per DISPLAY+XAUTHORITY serves:
   - GetGeometry (frame size, ~0.03 ms vs spawning xdotool),
   - GetImage (raw RGB pixels with server-side crop, ~5 ms full 1280x800 and ~0.4 ms cropped, skipping PNG round-trips),
   - XTEST FakeInput (pointer move/click/double-click/drag/scroll, ~0.09 ms vs ~110 ms per xdotool spawn),
   - XDamage (event-driven, region-filtered settle armed BEFORE an action runs so fast paints are never missed).
   Typing and key chords stay on xdotool for layout/keysym fidelity. Every caller falls back to the CLI tools if X11
   cannot be reached, lacks an extension, or INTENTIC_X11_DIRECT=0 is set. */

const CONNECT_TIMEOUT_MS = 1_500;
const REQUEST_TIMEOUT_MS = 5_000;
// A 4K 32-bit GetImage reply is ~33 MiB; cap above 8K RGBA so a corrupt stream cannot exhaust memory.
const MAX_REPLY_BYTES = 128 * 1024 * 1024;
const MAX_SETUP_BYTES = 512 * 1024;
const MAX_SCROLL_NOTCHES = 50;
const I16_MIN = -32_768;
const I16_MAX = 32_767;
const DOUBLE_CLICK_DELAY_MS = 40;
// Paced steps while button 1 is held: toolkits (GTK, Qt, Chromium) ignore zero-delay teleports as drags.
const DRAG_STEPS = 8;
const DRAG_STEP_MS = 12;

const BUTTON = { left: 1, middle: 2, right: 3 } satisfies Record<MouseButton, number>;
const WHEEL = { up: 4, down: 5, left: 6, right: 7 } satisfies Record<ScrollDirection, number>;

interface ReplyMessage {
    readonly head: Buffer;
    readonly body: Buffer;
}

interface PendingReply {
    readonly firstSeq: number;
    readonly replySeq: number;
    batchError: Error | undefined;
    readonly resolve: (reply: ReplyMessage) => void;
    readonly reject: (error: Error) => void;
    readonly timer: ReturnType<typeof setTimeout>;
}

// O(N) byte queue: copies incoming chunks straight into pre-allocated target buffers without quadratic Buffer.concat.
class ChunkQueue {
    readonly #chunks: Buffer[] = [];
    #headOffset = 0;
    #available = 0;

    get available(): number {
        return this.#available;
    }

    push(chunk: Buffer): void {
        if (chunk.length === 0) {
            return;
        }
        this.#chunks.push(chunk);
        this.#available += chunk.length;
    }

    drainInto(dst: Buffer, dstOffset: number, count: number): void {
        let copied = 0;
        while (copied < count) {
            const head = this.#chunks[0];
            if (head === undefined) {
                break;
            }
            const remaining = head.length - this.#headOffset;
            const take = Math.min(remaining, count - copied);
            head.copy(dst, dstOffset + copied, this.#headOffset, this.#headOffset + take);
            copied += take;
            this.#headOffset += take;
            this.#available -= take;
            if (this.#headOffset === head.length) {
                this.#chunks.shift();
                this.#headOffset = 0;
            }
        }
    }

    discard(count: number): void {
        let left = count;
        while (left > 0) {
            const head = this.#chunks[0];
            if (head === undefined) {
                break;
            }
            const remaining = head.length - this.#headOffset;
            const drop = Math.min(remaining, left);
            left -= drop;
            this.#headOffset += drop;
            this.#available -= drop;
            if (this.#headOffset === head.length) {
                this.#chunks.shift();
                this.#headOffset = 0;
            }
        }
    }
}

const ctz32 = (value: number): number => {
    let bits = value >>> 0;
    let zeros = 0;
    while (bits !== 0 && (bits & 1) === 0) {
        bits >>>= 1;
        zeros += 1;
    }
    return zeros;
};

const widenSeq = (low16: number, heard: number): number => heard + ((low16 - (heard & 0xffff)) & 0xffff);

const readCookieFor = async (env: NodeJS.ProcessEnv, displayNumber: number): Promise<XAuthCookie | undefined> => {
    const explicit = env["XAUTHORITY"];
    const home = env["HOME"] ?? homedir();
    const path = explicit !== undefined && explicit !== "" ? explicit : home === "" ? undefined : join(home, ".Xauthority");
    if (path === undefined) {
        return undefined;
    }
    const bytes = await readFile(path).catch(() => undefined);
    return bytes === undefined ? undefined : readXAuthorityCookie(bytes, hostname(), displayNumber);
};

const dialSocket = (target: { readonly path: string } | { readonly host: string; readonly port: number }): Promise<Socket> =>
    new Promise((resolve, reject) => {
        const socket = "path" in target ? connect({ path: target.path }) : connect({ host: target.host, port: target.port });
        let done = false;
        const finish = (err?: Error): void => {
            if (done) {
                return;
            }
            done = true;
            clearTimeout(timer);
            socket.off("connect", onConnect);
            socket.off("error", onError);
            if (err !== undefined) {
                socket.destroy();
                reject(err);
                return;
            }
            resolve(socket);
        };
        const onConnect = (): void => finish();
        const onError = (error: Error): void => finish(error);
        const timer = setTimeout(() => finish(new Error("X11 connect timed out")), CONNECT_TIMEOUT_MS);
        socket.once("connect", onConnect);
        socket.once("error", onError);
    });

const openDisplaySocket = async (address: DisplayAddress): Promise<Socket> => {
    if (address.host !== undefined) {
        return await dialSocket({ host: address.host, port: 6_000 + address.number });
    }
    const socketPath = `/tmp/.X11-unix/X${address.number}`;
    try {
        return await dialSocket({ path: socketPath });
    } catch {
        // Linux X servers also bind the abstract namespace socket, which survives an unlinked /tmp/.X11-unix entry.
        return await dialSocket({ path: `\u0000${socketPath}` });
    }
};

const handshake = (socket: Socket, screen: number, cookie: XAuthCookie | undefined): Promise<{ readonly setup: X11Setup; readonly leftover: Buffer }> =>
    new Promise((resolve, reject) => {
        const queue = new ChunkQueue();
        const head = Buffer.allocUnsafe(8);
        let haveHead = false;
        let totalLen = 0;
        let finished = false;
        const finish = (err?: Error, result?: { readonly setup: X11Setup; readonly leftover: Buffer }): void => {
            if (finished) {
                return;
            }
            finished = true;
            clearTimeout(timer);
            socket.off("data", onData);
            socket.off("error", onError);
            socket.off("close", onClose);
            if (err !== undefined) {
                reject(err);
                return;
            }
            if (result !== undefined) {
                resolve(result);
            }
        };
        const onError = (error: Error): void => finish(error);
        const onClose = (): void => finish(new Error("X11 connection closed during setup"));
        const onData = (chunk: Buffer): void => {
            queue.push(chunk);
            if (!haveHead && queue.available >= 8) {
                queue.drainInto(head, 0, 8);
                haveHead = true;
                totalLen = setupReplyLength(head);
                if (totalLen > MAX_SETUP_BYTES) {
                    finish(new Error(`X11 setup reply too large (${totalLen} bytes)`));
                    return;
                }
            }
            if (!haveHead || queue.available < totalLen - 8) {
                return;
            }
            const full = Buffer.allocUnsafe(totalLen);
            head.copy(full, 0, 0, 8);
            queue.drainInto(full, 8, totalLen - 8);
            const leftover = Buffer.allocUnsafe(queue.available);
            if (leftover.length > 0) {
                queue.drainInto(leftover, 0, leftover.length);
            }
            try {
                finish(undefined, { setup: parseSetupReply(full, screen), leftover });
            } catch (error) {
                finish(error instanceof Error ? error : new Error(String(error)));
            }
        };
        const timer = setTimeout(() => finish(new Error("X11 handshake timed out")), CONNECT_TIMEOUT_MS);
        socket.on("data", onData);
        socket.once("error", onError);
        socket.once("close", onClose);
        socket.write(helloMessage(cookie));
    });

class X11Session {
    readonly setup: X11Setup;
    xtest: ExtensionInfo | undefined;
    damage: ExtensionInfo | undefined;

    readonly #socket: Socket;
    readonly #queue = new ChunkQueue();
    readonly #head = Buffer.allocUnsafe(32);
    readonly #pending: PendingReply[] = [];
    readonly #damageListeners = new Map<number, (area: Rect) => void>();
    readonly #closeListeners = new Set<() => void>();
    readonly #idShift: number;
    readonly #idLimit: number;
    readonly #onEvict: () => void;

    #idCounter = 0;
    #sentSeq = 0;
    #heardSeq = 0;
    #active = 0;
    #closed = false;
    // Active multi-chunk payload read: either a reply body (`#body`) or extra GenericEvent bytes to skip (`#skipBytes`).
    #bodyHead: Buffer | undefined;
    #body: Buffer | undefined;
    #bodyFilled = 0;
    #skipBytes = 0;

    constructor(socket: Socket, setup: X11Setup, leftover: Buffer, onEvict: () => void) {
        this.#socket = socket;
        this.setup = setup;
        this.#idShift = ctz32(setup.idMask);
        this.#idLimit = setup.idMask >>> this.#idShift;
        this.#onEvict = onEvict;
        // Idle connections never keep Node or Bun from exiting; active requests and watches ref the socket while running.
        socket.unref();
        socket.on("data", (chunk: Buffer) => {
            this.#queue.push(chunk);
            this.#pump();
        });
        socket.on("error", () => this.close());
        socket.on("close", () => this.close());
        if (leftover.length > 0) {
            this.#queue.push(leftover);
            this.#pump();
        }
    }

    get closed(): boolean {
        return this.#closed;
    }

    close(): void {
        if (this.#closed) {
            return;
        }
        this.#closed = true;
        this.#onEvict();
        this.#socket.destroy();
        const err = new Error("X11 connection closed");
        while (this.#pending.length > 0) {
            const next = this.#pending.shift();
            if (next !== undefined) {
                clearTimeout(next.timer);
                next.reject(err);
            }
        }
        this.#damageListeners.clear();
        const closeListeners = Array.from(this.#closeListeners);
        this.#closeListeners.clear();
        for (const listener of closeListeners) {
            listener();
        }
    }

    #hold(): void {
        this.#active += 1;
        if (this.#active === 1) {
            this.#socket.ref();
        }
    }

    #release(): void {
        this.#active = Math.max(0, this.#active - 1);
        if (this.#active === 0 && !this.#closed) {
            this.#socket.unref();
        }
    }

    #nextId(): number {
        this.#idCounter = (this.#idCounter % this.#idLimit) + 1;
        return (this.setup.idBase | (this.#idCounter << this.#idShift)) >>> 0;
    }

    #sendRaw(requests: readonly Buffer[], replyRequest: Buffer, timeoutMs: number): Promise<ReplyMessage> {
        if (this.#closed) {
            return Promise.reject(new Error("X11 connection closed"));
        }
        const firstSeq = this.#sentSeq + 1;
        this.#sentSeq += requests.length + 1;
        const replySeq = this.#sentSeq;
        this.#hold();
        const payload = requests.length === 0 ? replyRequest : Buffer.concat([...requests, replyRequest]);
        return new Promise((resolve, reject) => {
            const done = (err?: Error, reply?: ReplyMessage): void => {
                clearTimeout(timer);
                this.#release();
                if (err !== undefined) {
                    reject(err);
                } else if (reply !== undefined) {
                    resolve(reply);
                }
            };
            const timer = setTimeout(() => {
                this.close();
                done(new Error("X11 request timed out"));
            }, timeoutMs);
            this.#pending.push({
                firstSeq,
                replySeq,
                batchError: undefined,
                resolve: (reply) => done(undefined, reply),
                reject: (err) => done(err),
                timer,
            });
            this.#socket.write(payload);
        });
    }

    #fire(request: Buffer): void {
        if (this.#closed) {
            return;
        }
        this.#sentSeq += 1;
        this.#socket.write(request);
    }

    #pump(): void {
        while (!this.#closed) {
            if (this.#skipBytes > 0) {
                const take = Math.min(this.#skipBytes, this.#queue.available);
                if (take === 0) {
                    return;
                }
                this.#queue.discard(take);
                this.#skipBytes -= take;
                continue;
            }
            if (this.#body !== undefined) {
                const take = Math.min(this.#body.length - this.#bodyFilled, this.#queue.available);
                if (take === 0) {
                    return;
                }
                this.#queue.drainInto(this.#body, this.#bodyFilled, take);
                this.#bodyFilled += take;
                if (this.#bodyFilled < this.#body.length) {
                    return;
                }
                const head = this.#bodyHead;
                const body = this.#body;
                this.#bodyHead = undefined;
                this.#body = undefined;
                this.#bodyFilled = 0;
                if (head !== undefined) {
                    this.#deliverReply(head, body);
                }
                continue;
            }
            if (this.#queue.available < 32) {
                return;
            }
            this.#queue.drainInto(this.#head, 0, 32);
            this.#handleHead();
        }
    }

    #handleHead(): void {
        const kind = this.#head[0] ?? 0;
        if (kind === 0) {
            this.#deliverError(Buffer.from(this.#head));
            return;
        }
        if (kind === 1) {
            const extra = this.#head.readUInt32LE(4) * 4;
            if (extra > MAX_REPLY_BYTES) {
                this.close();
                return;
            }
            const head = Buffer.from(this.#head);
            if (extra === 0) {
                this.#deliverReply(head, Buffer.alloc(0));
                return;
            }
            this.#bodyHead = head;
            this.#body = Buffer.allocUnsafe(extra);
            this.#bodyFilled = 0;
            return;
        }
        const eventCode = kind & 0x7f;
        if (eventCode === 35) {
            const extra = this.#head.readUInt32LE(4) * 4;
            if (extra > MAX_REPLY_BYTES) {
                this.close();
                return;
            }
            this.#skipBytes = extra;
            return;
        }
        if (this.damage !== undefined && eventCode === this.damage.firstEvent) {
            const damaged = parseDamageEvent(this.#head);
            this.#damageListeners.get(damaged.damage)?.(damaged.area);
        }
    }

    #deliverReply(head: Buffer, body: Buffer): void {
        const seq = widenSeq(head.readUInt16LE(2), this.#heardSeq);
        this.#heardSeq = seq;
        while (this.#pending.length > 0) {
            const front = this.#pending[0];
            if (front === undefined || front.replySeq > seq) {
                return;
            }
            this.#pending.shift();
            if (front.replySeq < seq) {
                front.reject(new Error("X11 reply sequence skipped"));
                continue;
            }
            if (front.batchError !== undefined) {
                front.reject(front.batchError);
            } else {
                front.resolve({ head, body });
            }
            return;
        }
    }

    #deliverError(packet: Buffer): void {
        const parsed = parseErrorPacket(packet);
        const seq = widenSeq(parsed.seq, this.#heardSeq);
        this.#heardSeq = seq;
        const err = new Error(`X11 error ${parsed.code} on request ${parsed.major}.${parsed.minor} (value ${parsed.value})`);
        for (let i = 0; i < this.#pending.length; i += 1) {
            const entry = this.#pending[i];
            if (entry === undefined) {
                continue;
            }
            if (seq === entry.replySeq) {
                this.#pending.splice(i, 1);
                entry.reject(err);
                return;
            }
            if (seq >= entry.firstSeq && seq < entry.replySeq) {
                entry.batchError ??= err;
                return;
            }
        }
    }

    async initExtensions(): Promise<void> {
        const [xtestReply, damageReply] = await Promise.all([
            this.#sendRaw([], queryExtensionRequest("XTEST"), REQUEST_TIMEOUT_MS),
            this.#sendRaw([], queryExtensionRequest("DAMAGE"), REQUEST_TIMEOUT_MS),
        ]);
        const xtest = parseExtensionReply(xtestReply.head);
        if (xtest.present) {
            this.xtest = xtest;
        }
        const damage = parseExtensionReply(damageReply.head);
        if (damage.present) {
            // DamageQueryVersion is required by the XDamage spec before creating any Damage resource.
            const negotiated = await this.#sendRaw([], damageQueryVersionRequest(damage.major, 1, 1), REQUEST_TIMEOUT_MS).catch(() => undefined);
            if (negotiated !== undefined) {
                this.damage = damage;
            }
        }
    }

    async geometry(): Promise<Rect> {
        const reply = await this.#sendRaw([], getGeometryRequest(this.setup.root), REQUEST_TIMEOUT_MS);
        return parseGeometryReply(reply.head);
    }

    async sync(): Promise<void> {
        await this.#sendRaw([], getInputFocusRequest(), REQUEST_TIMEOUT_MS);
    }

    async batch(requests: readonly Buffer[]): Promise<void> {
        await this.#sendRaw(requests, getInputFocusRequest(), REQUEST_TIMEOUT_MS);
    }

    async grabImage(x: number, y: number, width: number, height: number): Promise<Pixels | undefined> {
        const reply = await this.#sendRaw([], getImageRequest(this.setup.root, x, y, width, height), REQUEST_TIMEOUT_MS);
        return decodeImagePixels(reply.body, width, height, this.setup.format);
    }

    // Registers an XDamage watch on root before an action runs, syncing so DamageCreate's own initial event is
    // discarded and any subsequent paint (even sub-millisecond) is recorded before `wait()` starts.
    async watchDamage(region?: Rect): Promise<ChangeWatch | undefined> {
        const damage = this.damage;
        if (damage === undefined || this.#closed) {
            return undefined;
        }
        const damageId = this.#nextId();
        this.#hold();
        try {
            await this.batch([damageCreateRequest(damage.major, damageId, this.setup.root, DAMAGE_REPORT_RAW_RECTANGLES)]);
        } catch {
            this.#release();
            return undefined;
        }
        let changed = false;
        let lastChangeAt = 0;
        let closed = false;
        let onUpdate: (() => void) | undefined;
        let onDisconnect: (() => void) | undefined;
        const onDamage = (area: Rect): void => {
            if (closed) {
                return;
            }
            if (region !== undefined && !rectsIntersect(area, region)) {
                return;
            }
            changed = true;
            lastChangeAt = performance.now();
            onUpdate?.();
        };
        const onClose = (): void => {
            closed = true;
            onDisconnect?.();
        };
        this.#damageListeners.set(damageId, onDamage);
        this.#closeListeners.add(onClose);

        const close = (): void => {
            if (closed) {
                return;
            }
            closed = true;
            this.#damageListeners.delete(damageId);
            this.#closeListeners.delete(onClose);
            onDisconnect?.();
            if (!this.#closed) {
                this.#fire(damageDestroyRequest(damage.major, damageId));
            }
            this.#release();
        };

        // What `settled` answered for is over: a wait after it hears of what is drawn from then on.
        const wait = async (maxMs: number, quietMs: number): Promise<SettleOutcome | undefined> => {
            if (closed || this.#closed || !Number.isFinite(maxMs) || !Number.isFinite(quietMs) || maxMs < 0 || quietMs < 0) {
                return undefined;
            }
            // Flush any DamageNotify already generated by an external tool (xdotool, cua-driver) before checking state.
            try {
                await this.sync();
            } catch {
                return undefined;
            }
            if (closed || this.#closed) {
                return undefined;
            }
            const deadline = performance.now() + maxMs;
            return await new Promise<SettleOutcome | undefined>((resolve) => {
                let done = false;
                let quietTimer: ReturnType<typeof setTimeout> | undefined;
                let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
                const finish = (outcome: SettleOutcome | undefined): void => {
                    if (done) {
                        return;
                    }
                    done = true;
                    onUpdate = undefined;
                    onDisconnect = undefined;
                    clearTimeout(quietTimer);
                    clearTimeout(deadlineTimer);
                    resolve(outcome);
                };
                const check = (): void => {
                    clearTimeout(quietTimer);
                    quietTimer = undefined;
                    const now = performance.now();
                    if (changed && now - lastChangeAt >= quietMs) {
                        changed = false;
                        finish("settled");
                        return;
                    }
                    if (now >= deadline) {
                        finish(changed ? "moving" : "unchanged");
                        return;
                    }
                    if (changed) {
                        const waitQuiet = Math.max(0, lastChangeAt + quietMs - now);
                        if (now + waitQuiet <= deadline) {
                            quietTimer = setTimeout(check, Math.ceil(waitQuiet));
                        }
                    }
                };
                onUpdate = check;
                onDisconnect = () => finish(undefined);
                check();
                if (!done) {
                    deadlineTimer = setTimeout(() => finish(changed ? "moving" : "unchanged"), Math.max(0, Math.ceil(deadline - performance.now())));
                }
            });
        };

        return { wait, close };
    }
}

// One persistent session per (DISPLAY, XAUTHORITY); evicted automatically on disconnect so a restarted server reconnects.
const sessions = new Map<string, Promise<X11Session | undefined>>();

export const closeX11 = (): void => {
    const open = [...sessions.values()];
    sessions.clear();
    for (const pending of open) {
        void pending.then((session) => session?.close());
    }
};

const directDisabled = (env: NodeJS.ProcessEnv): boolean => env["INTENTIC_X11_DIRECT"] === "0" || env["INTENTIC_X11_DIRECT"] === "";

const sessionFor = async (): Promise<X11Session | undefined> => {
    if (process.platform !== "linux") {
        return undefined;
    }
    const env = environment();
    if (directDisabled(env)) {
        return undefined;
    }
    const display = env["DISPLAY"];
    if (display === undefined || display === "") {
        return undefined;
    }
    const address = parseDisplay(display);
    if (address === undefined) {
        return undefined;
    }
    const key = `${display}\u0000${env["XAUTHORITY"] ?? ""}`;
    const existing = sessions.get(key);
    if (existing !== undefined) {
        const ready = await existing;
        if (ready !== undefined && !ready.closed) {
            return ready;
        }
        if (sessions.get(key) === existing) {
            sessions.delete(key);
        }
    }
    const evict = (): void => {
        if (sessions.get(key) === pending) {
            sessions.delete(key);
        }
    };
    const pending: Promise<X11Session | undefined> = (async (): Promise<X11Session | undefined> => {
        let socket: Socket | undefined;
        try {
            const cookie = await readCookieFor(env, address.number);
            socket = await openDisplaySocket(address);
            const { setup, leftover } = await handshake(socket, address.screen, cookie);
            const session = new X11Session(socket, setup, leftover, evict);
            await session.initExtensions();
            return session;
        } catch {
            socket?.destroy();
            evict();
            return undefined;
        }
    })();
    sessions.set(key, pending);
    return await pending;
};

const toI16 = (value: number): number | undefined => {
    if (!Number.isFinite(value)) {
        return undefined;
    }
    const rounded = Math.round(value);
    return rounded >= I16_MIN && rounded <= I16_MAX ? rounded : undefined;
};

const pointI16 = (at: Point): readonly [number, number] | undefined => {
    const x = toI16(at.x);
    const y = toI16(at.y);
    return x === undefined || y === undefined ? undefined : [x, y];
};

export const x11Frame = async (): Promise<ScreenFrame | undefined> => {
    const session = await sessionFor();
    if (session === undefined) {
        return undefined;
    }
    try {
        const geom = await session.geometry();
        return geom.width > 0 && geom.height > 0 ? { width: geom.width, height: geom.height, origin: { x: 0, y: 0 } } : undefined;
    } catch {
        return undefined;
    }
};

// Raw RGB pixels via X11 GetImage. A region wholly inside the root window is fetched cropped server-side; an
// overhanging or fractional region fetches the whole screen so the caller's crop clips or refuses it identically.
export const x11CapturePixels = async (region?: Rect): Promise<Pixels | undefined> => {
    const session = await sessionFor();
    if (session === undefined) {
        return undefined;
    }
    try {
        const geom = await session.geometry();
        if (geom.width <= 0 || geom.height <= 0) {
            return undefined;
        }
        const fits =
            region !== undefined &&
            Number.isInteger(region.x) &&
            Number.isInteger(region.y) &&
            Number.isInteger(region.width) &&
            Number.isInteger(region.height) &&
            region.x >= 0 &&
            region.y >= 0 &&
            region.width > 0 &&
            region.height > 0 &&
            region.x + region.width <= geom.width &&
            region.y + region.height <= geom.height;
        if (fits) {
            return await session.grabImage(region.x, region.y, region.width, region.height);
        }
        return await session.grabImage(0, 0, geom.width, geom.height);
    } catch {
        return undefined;
    }
};

export const x11WatchChanges = async (region?: Rect): Promise<ChangeWatch | undefined> => {
    const session = await sessionFor();
    if (session === undefined) {
        return undefined;
    }
    return await session.watchDamage(region);
};

export const x11Move = async (to: Point): Promise<boolean> => {
    const at = pointI16(to);
    const session = at === undefined ? undefined : await sessionFor();
    if (at === undefined || session?.xtest === undefined) {
        return false;
    }
    try {
        await session.batch([fakeInputRequest(session.xtest.major, XTEST_MOTION, 0, session.setup.root, at[0], at[1])]);
        return true;
    } catch {
        return false;
    }
};

export const x11Click = async (at: Point, button: MouseButton): Promise<boolean> => {
    const point = pointI16(at);
    const session = point === undefined ? undefined : await sessionFor();
    if (point === undefined || session?.xtest === undefined) {
        return false;
    }
    const { major } = session.xtest;
    const { root } = session.setup;
    const code = BUTTON[button];
    try {
        await session.batch([
            fakeInputRequest(major, XTEST_MOTION, 0, root, point[0], point[1]),
            fakeInputRequest(major, XTEST_BUTTON_PRESS, code, root, 0, 0),
            fakeInputRequest(major, XTEST_BUTTON_RELEASE, code, root, 0, 0),
        ]);
        return true;
    } catch {
        return false;
    }
};

export const x11DoubleClick = async (at: Point): Promise<boolean> => {
    const point = pointI16(at);
    const session = point === undefined ? undefined : await sessionFor();
    if (point === undefined || session?.xtest === undefined) {
        return false;
    }
    const { major } = session.xtest;
    const { root } = session.setup;
    try {
        await session.batch([
            fakeInputRequest(major, XTEST_MOTION, 0, root, point[0], point[1]),
            fakeInputRequest(major, XTEST_BUTTON_PRESS, 1, root, 0, 0),
            fakeInputRequest(major, XTEST_BUTTON_RELEASE, 1, root, 0, 0),
        ]);
        await sleep(DOUBLE_CLICK_DELAY_MS);
        await session.batch([
            fakeInputRequest(major, XTEST_BUTTON_PRESS, 1, root, 0, 0),
            fakeInputRequest(major, XTEST_BUTTON_RELEASE, 1, root, 0, 0),
        ]);
        return true;
    } catch {
        return false;
    }
};

export const x11Drag = async (from: Point, to: Point): Promise<boolean> => {
    const start = pointI16(from);
    const end = pointI16(to);
    const session = start === undefined || end === undefined ? undefined : await sessionFor();
    if (start === undefined || end === undefined || session?.xtest === undefined) {
        return false;
    }
    const { major } = session.xtest;
    const { root } = session.setup;
    try {
        await session.batch([
            fakeInputRequest(major, XTEST_MOTION, 0, root, start[0], start[1]),
            fakeInputRequest(major, XTEST_BUTTON_PRESS, 1, root, 0, 0),
        ]);
    } catch {
        return false;
    }
    try {
        // allow(product-polling): a drag's motion paced in steps so toolkits see motion with the button down; waits for nothing
        for (let step = 1; step <= DRAG_STEPS; step += 1) {
            await sleep(DRAG_STEP_MS);
            const x = Math.round(start[0] + ((end[0] - start[0]) * step) / DRAG_STEPS);
            const y = Math.round(start[1] + ((end[1] - start[1]) * step) / DRAG_STEPS);
            await session.batch([fakeInputRequest(major, XTEST_MOTION, 0, root, x, y)]);
        }
        return true;
    } catch {
        return false;
    } finally {
        // Always release button 1 so a failed step never leaves the mouse button stuck down.
        await session.batch([fakeInputRequest(major, XTEST_BUTTON_RELEASE, 1, root, 0, 0)]).catch(() => undefined);
    }
};

export const x11Scroll = async (at: Point, direction: ScrollDirection, amount: number): Promise<boolean> => {
    const point = pointI16(at);
    if (point === undefined || !Number.isFinite(amount)) {
        return false;
    }
    const notches = Math.max(1, Math.round(amount));
    if (notches > MAX_SCROLL_NOTCHES) {
        return false;
    }
    const session = await sessionFor();
    if (session?.xtest === undefined) {
        return false;
    }
    const { major } = session.xtest;
    const { root } = session.setup;
    const wheel = WHEEL[direction];
    const requests: Buffer[] = [fakeInputRequest(major, XTEST_MOTION, 0, root, point[0], point[1])];
    for (let i = 0; i < notches; i += 1) {
        requests.push(fakeInputRequest(major, XTEST_BUTTON_PRESS, wheel, root, 0, 0));
        requests.push(fakeInputRequest(major, XTEST_BUTTON_RELEASE, wheel, root, 0, 0));
    }
    try {
        await session.batch(requests);
        return true;
    } catch {
        return false;
    }
};
