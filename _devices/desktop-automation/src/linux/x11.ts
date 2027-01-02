import { readFile } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { errorMessage } from "@intentic/base/errors";
import type { Modifier } from "../keys.js";
import { downscaleBgrx, type Pixels } from "../png.js";
import { notchesOf, type PointerAct, withoutDrop } from "../pointer-acts.js";
import { environment } from "../run.js";
import type { SettleOutcome } from "../settle.js";
import { type ChangeWatch, DesktopError, type DisplayInfo, type MouseButton, type Patience, type Point, type Rect, type ScreenFrame, type ScrollDirection, type Size, type WindowInfo } from "../types.js";
import {
    ATOM_CARDINAL,
    ATOM_STRING,
    ATOM_WINDOW,
    ATOM_WM_CLASS,
    ATOM_WM_NAME,
    changeWindowEventMaskRequest,
    DAMAGE_REPORT_RAW_RECTANGLES,
    damageCreateRequest,
    damageDestroyRequest,
    damageQueryVersionRequest,
    decodeImagePixels,
    type DisplayAddress,
    type ExtensionInfo,
    fakeInputRequest,
    getAtomNameRequest,
    getGeometryRequest,
    getImageRequest,
    getInputFocusRequest,
    getModifierMappingRequest,
    getPropertyRequest,
    helloMessage,
    internAtomRequest,
    isFastBgrxFormat,
    parseButtonHeld,
    parseDamageEvent,
    parseDisplay,
    parseErrorPacket,
    parseExtensionReply,
    parseGenericEvent,
    parseGeometryReply,
    parseGetAtomNameReply,
    parseGetPropertyReply,
    parseInternAtomReply,
    parseModifierMapping,
    parsePropertyNotifyEvent,
    parsePropertyU32List,
    parseRandrMonitorsReply,
    parseRandrVersionReply,
    parseSetupReply,
    parseTranslateCoordinatesReply,
    parseWmClass,
    PROPERTY_CHANGE_MASK,
    type PropertyNotifyEvent,
    queryExtensionRequest,
    queryPointerRequest,
    randrGetMonitorsRequest,
    randrQueryVersionRequest,
    readXAuthorityCookie,
    rectsIntersect,
    sendClientMessageRequest,
    setupReplyLength,
    SUBSTRUCTURE_NOTIFY_MASK,
    SUBSTRUCTURE_REDIRECT_MASK,
    translateCoordinatesRequest,
    type X11Setup,
    type XAuthCookie,
    XINPUT_RAW_BUTTON_RELEASE,
    xinputHearReleasesRequest,
    xinputQueryVersionRequest,
    XTEST_BUTTON_PRESS,
    XTEST_BUTTON_RELEASE,
    XTEST_KEY_PRESS,
    XTEST_KEY_RELEASE,
    XTEST_MOTION,
} from "./x11-wire.js";

/* DIRECT X11 OVER THE WIRE (no native modules, no helper binary, works inside a single-file bundle).
   One persistent connection per DISPLAY+XAUTHORITY serves:
   - GetGeometry (frame size, ~0.03 ms vs spawning xdotool),
   - GetImage (raw RGB pixels with server-side crop and direct BGRX->shrunk RGB downscale, skipping PNG round-trips),
   - XTEST FakeInput (everything the pointer does, ~0.09 ms for a click vs ~110 ms per xdotool spawn),
   - XDamage (event-driven, region-filtered settle armed BEFORE an action runs so fast paints are never missed),
   - EWMH window listing & focus (_NET_CLIENT_LIST + TranslateCoordinates + _NET_ACTIVE_WINDOW, ~0.5 ms vs ~230 ms),
   - RandR 1.5 active monitor listing (RRGetMonitors, ~0.1 ms vs spawning xrandr).
   Typing and key chords stay on xdotool for layout/keysym fidelity. Every caller falls back to the CLI tools if X11
   cannot be reached, lacks an extension, or INTENTIC_X11_DIRECT=0 is set. */

const CONNECT_TIMEOUT_MS = 1_500;
const REQUEST_TIMEOUT_MS = 5_000;
// A 4K 32-bit GetImage reply is ~33 MiB; cap above 8K RGBA so a corrupt stream cannot exhaust memory.
const MAX_REPLY_BYTES = 128 * 1024 * 1024;
const MAX_SETUP_BYTES = 512 * 1024;
const I16_MIN = -32_768;
const I16_MAX = 32_767;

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

// O(N) byte queue with O(1) chunk dequeue: copies incoming chunks straight into pre-allocated target buffers without
// quadratic Buffer.concat or Array.shift on multi-megabyte 4K GetImage replies.
class ChunkQueue {
    readonly #chunks: Buffer[] = [];
    #headIndex = 0;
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

    #advanceChunk(): void {
        this.#headIndex += 1;
        this.#headOffset = 0;
        if (this.#headIndex === this.#chunks.length) {
            this.#chunks.length = 0;
            this.#headIndex = 0;
        } else if (this.#headIndex >= 64) {
            this.#chunks.splice(0, this.#headIndex);
            this.#headIndex = 0;
        }
    }

    drainInto(dst: Buffer, dstOffset: number, count: number): void {
        let copied = 0;
        while (copied < count) {
            const head = this.#chunks[this.#headIndex];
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
                this.#advanceChunk();
            }
        }
    }

    discard(count: number): void {
        let left = count;
        while (left > 0) {
            const head = this.#chunks[this.#headIndex];
            if (head === undefined) {
                break;
            }
            const remaining = head.length - this.#headOffset;
            const drop = Math.min(remaining, left);
            left -= drop;
            this.#headOffset += drop;
            this.#available -= drop;
            if (this.#headOffset === head.length) {
                this.#advanceChunk();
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

interface EwmhAtoms {
    readonly clientList: number;
    readonly activeWindow: number;
    readonly netWmName: number;
    readonly utf8String: number;
    readonly netWmPid: number;
    readonly netWmDesktop: number;
    readonly currentDesktop: number;
}

const FOCUS_SYNC_MS = 500;

class X11Session {
    readonly setup: X11Setup;
    xtest: ExtensionInfo | undefined;
    damage: ExtensionInfo | undefined;
    randrMonitors: ExtensionInfo | undefined;
    xinput: ExtensionInfo | undefined;

    readonly #socket: Socket;
    readonly #queue = new ChunkQueue();
    readonly #head = Buffer.allocUnsafe(32);
    readonly #pending: PendingReply[] = [];
    readonly #damageListeners = new Map<number, (area: Rect) => void>();
    readonly #propertyListeners = new Set<(event: PropertyNotifyEvent) => void>();
    readonly #releaseListeners = new Set<() => void>();
    readonly #closeListeners = new Set<() => void>();
    readonly #idShift: number;
    readonly #idLimit: number;
    readonly #onEvict: () => void;

    #atoms: Promise<EwmhAtoms> | undefined;
    #idCounter = 0;
    #sentSeq = 0;
    #heardSeq = 0;
    #active = 0;
    #rootPropertyCount = 0;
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
        this.#propertyListeners.clear();
        this.#releaseListeners.clear();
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

    // Sends N reply-bearing requests in one socket.write syscall, settling each independently so a single BadWindow
    // error never fails the rest of the pipeline.
    #sendPipelined(requests: readonly Buffer[], timeoutMs: number): Promise<ReplyMessage>[] {
        if (requests.length === 0) {
            return [];
        }
        if (this.#closed) {
            return requests.map(() => Promise.reject(new Error("X11 connection closed")));
        }
        const promises: Promise<ReplyMessage>[] = [];
        for (let i = 0; i < requests.length; i += 1) {
            this.#sentSeq += 1;
            const seq = this.#sentSeq;
            this.#hold();
            promises.push(
                new Promise<ReplyMessage>((resolve, reject) => {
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
                        firstSeq: seq,
                        replySeq: seq,
                        batchError: undefined,
                        resolve: (reply) => done(undefined, reply),
                        reject: (err) => done(err),
                        timer,
                    });
                }),
            );
        }
        this.#socket.write(requests.length === 1 ? requests[0]! : Buffer.concat(requests));
        return promises;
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
            const { extension, kind: event } = parseGenericEvent(this.#head);
            if (extension === this.xinput?.major && event === XINPUT_RAW_BUTTON_RELEASE) {
                for (const listener of this.#releaseListeners) {
                    listener();
                }
            }
            return;
        }
        if (eventCode === 28 && this.#propertyListeners.size > 0) {
            const event = parsePropertyNotifyEvent(this.#head);
            for (const listener of this.#propertyListeners) {
                listener(event);
            }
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
        const [xtestReply, damageReply, randrReply, xinputReply] = await Promise.all(
            this.#sendPipelined(
                [queryExtensionRequest("XTEST"), queryExtensionRequest("DAMAGE"), queryExtensionRequest("RANDR"), queryExtensionRequest("XInputExtension")],
                REQUEST_TIMEOUT_MS,
            ),
        );
        if (xtestReply === undefined || damageReply === undefined || randrReply === undefined || xinputReply === undefined) {
            return;
        }
        const xtest = parseExtensionReply(xtestReply.head);
        if (xtest.present) {
            this.xtest = xtest;
        }
        const damage = parseExtensionReply(damageReply.head);
        const randr = parseExtensionReply(randrReply.head);
        const xinput = parseExtensionReply(xinputReply.head);
        const versionRequests: Buffer[] = [];
        let damageIdx = -1;
        let randrIdx = -1;
        let xinputIdx = -1;
        if (damage.present) {
            // DamageQueryVersion is required by the XDamage spec before creating any Damage resource.
            damageIdx = versionRequests.length;
            versionRequests.push(damageQueryVersionRequest(damage.major, 1, 1));
        }
        if (randr.present) {
            randrIdx = versionRequests.length;
            versionRequests.push(randrQueryVersionRequest(randr.major, 1, 5));
        }
        if (xinput.present) {
            xinputIdx = versionRequests.length;
            versionRequests.push(xinputQueryVersionRequest(xinput.major, 2, 1));
        }
        if (versionRequests.length === 0) {
            return;
        }
        const settled = await Promise.allSettled(this.#sendPipelined(versionRequests, REQUEST_TIMEOUT_MS));
        if (damageIdx >= 0 && settled[damageIdx]?.status === "fulfilled") {
            this.damage = damage;
        }
        // A server of XInput 1 alone has no such request, and answers with an error.
        if (xinputIdx >= 0 && settled[xinputIdx]?.status === "fulfilled") {
            this.xinput = xinput;
        }
        if (randrIdx >= 0) {
            const randrVer = settled[randrIdx];
            if (randrVer?.status === "fulfilled") {
                const { major, minor } = parseRandrVersionReply(randrVer.value.head);
                if (major > 1 || (major === 1 && minor >= 5)) {
                    this.randrMonitors = randr;
                }
            }
        }
    }

    async #ewmhAtoms(): Promise<EwmhAtoms> {
        this.#atoms ??= Promise.all(
            this.#sendPipelined(
                [
                    internAtomRequest("_NET_CLIENT_LIST"),
                    internAtomRequest("_NET_ACTIVE_WINDOW"),
                    internAtomRequest("_NET_WM_NAME"),
                    internAtomRequest("UTF8_STRING"),
                    internAtomRequest("_NET_WM_PID"),
                    internAtomRequest("_NET_WM_DESKTOP"),
                    internAtomRequest("_NET_CURRENT_DESKTOP"),
                ],
                REQUEST_TIMEOUT_MS,
            ),
        )
            .then((replies) => {
                const [clientList, activeWindow, netWmName, utf8String, netWmPid, netWmDesktop, currentDesktop] = replies;
                if (
                    clientList === undefined ||
                    activeWindow === undefined ||
                    netWmName === undefined ||
                    utf8String === undefined ||
                    netWmPid === undefined ||
                    netWmDesktop === undefined ||
                    currentDesktop === undefined
                ) {
                    throw new Error("X11 InternAtom pipeline returned short reply");
                }
                return {
                    clientList: parseInternAtomReply(clientList.head),
                    activeWindow: parseInternAtomReply(activeWindow.head),
                    netWmName: parseInternAtomReply(netWmName.head),
                    utf8String: parseInternAtomReply(utf8String.head),
                    netWmPid: parseInternAtomReply(netWmPid.head),
                    netWmDesktop: parseInternAtomReply(netWmDesktop.head),
                    currentDesktop: parseInternAtomReply(currentDesktop.head),
                };
            })
            .catch((error) => {
                this.#atoms = undefined;
                throw error;
            });
        return await this.#atoms;
    }

    async geometry(): Promise<Rect> {
        const reply = await this.#sendRaw([], getGeometryRequest(this.setup.root), REQUEST_TIMEOUT_MS);
        return parseGeometryReply(reply.head);
    }

    async sync(): Promise<void> {
        await this.#sendRaw([], getInputFocusRequest(), REQUEST_TIMEOUT_MS);
    }

    /** `restMs` is how long the requests themselves make the server wait. */
    async batch(requests: readonly Buffer[], restMs = 0): Promise<void> {
        await this.#sendRaw(requests, getInputFocusRequest(), REQUEST_TIMEOUT_MS + restMs);
    }

    // What another program held by XTEST when it was killed stays down for everybody, the person's own mouse included. A
    // button nobody holds that way is let go of without a word to anyone.
    async letGo(): Promise<void> {
        const { xtest } = this;
        if (xtest !== undefined) {
            await this.batch(Object.values(BUTTON).map((button) => fakeInputRequest(xtest.major, XTEST_BUTTON_RELEASE, button, this.setup.root, 0, 0)));
        }
    }

    async buttonHeld(): Promise<boolean> {
        const { head } = await this.#sendRaw([], queryPointerRequest(this.setup.root), REQUEST_TIMEOUT_MS);
        return parseButtonHeld(head);
    }

    /** Waits until nobody holds a mouse button, and says whether somebody still does after `mostMs`. */
    async heldAfter(mostMs: number): Promise<boolean> {
        if (!(await this.buttonHeld())) {
            return false;
        }
        const { xinput } = this;
        const hear = (on: boolean): void => {
            if (xinput !== undefined) {
                this.#fire(xinputHearReleasesRequest(xinput.major, this.setup.root, on));
            }
        };
        return await new Promise<boolean>((resolve) => {
            const finish = (held: boolean): void => {
                clearTimeout(timer);
                this.#closeListeners.delete(gone);
                if (this.#releaseListeners.delete(look) && this.#releaseListeners.size === 0) {
                    hear(false);
                }
                resolve(held);
            };
            const gone = (): void => finish(false);
            const look = (): void => {
                this.buttonHeld().then((held) => (held ? undefined : finish(false)), gone);
            };
            const timer = setTimeout(() => finish(true), mostMs);
            this.#closeListeners.add(gone);
            this.#releaseListeners.add(look);
            hear(true);
            // It may have been let go of before the server was asked to say so.
            look();
        });
    }

    async modifierKeys(): Promise<Readonly<Record<Modifier, number>>> {
        const { head, body } = await this.#sendRaw([], getModifierMappingRequest(), REQUEST_TIMEOUT_MS);
        return parseModifierMapping(head, body);
    }

    async grabImageRaw(x: number, y: number, width: number, height: number): Promise<Buffer> {
        const reply = await this.#sendRaw([], getImageRequest(this.setup.root, x, y, width, height), REQUEST_TIMEOUT_MS);
        return reply.body;
    }

    async grabImage(x: number, y: number, width: number, height: number): Promise<Pixels | undefined> {
        const body = await this.grabImageRaw(x, y, width, height);
        return decodeImagePixels(body, width, height, this.setup.format);
    }

    // Active monitors via RandR 1.5 RRGetMonitors + pipelined GetAtomName; undefined when RandR 1.5 is absent.
    async displays(): Promise<DisplayInfo[] | undefined> {
        const randr = this.randrMonitors;
        if (randr === undefined || this.#closed) {
            return undefined;
        }
        const reply = await this.#sendRaw([], randrGetMonitorsRequest(randr.major, this.setup.root, true), REQUEST_TIMEOUT_MS);
        const raw = parseRandrMonitorsReply(reply.head, reply.body);
        if (raw.length === 0) {
            return undefined;
        }
        const nameReplies = await Promise.allSettled(
            this.#sendPipelined(
                raw.map((monitor) => getAtomNameRequest(monitor.nameAtom)),
                REQUEST_TIMEOUT_MS,
            ),
        );
        return raw.map((monitor, index) => {
            const nameReply = nameReplies[index];
            const name = nameReply?.status === "fulfilled" ? parseGetAtomNameReply(nameReply.value.head, nameReply.value.body) : "";
            return { name, primary: monitor.primary, bounds: monitor.bounds };
        });
    }

    // EWMH managed windows in two pipelined round-trips: root client/active list, then per-window geometry, absolute
    // root coordinates (avoiding reparenting-WM frame offsets), title, class and pid. Undefined when no EWMH WM sets
    // _NET_CLIENT_LIST on root.
    async windows(): Promise<WindowInfo[] | undefined> {
        if (this.#closed) {
            return undefined;
        }
        const atoms = await this.#ewmhAtoms();
        const [listReply, activeReply] = await Promise.all(
            this.#sendPipelined(
                [
                    getPropertyRequest(this.setup.root, atoms.clientList, ATOM_WINDOW),
                    getPropertyRequest(this.setup.root, atoms.activeWindow, ATOM_WINDOW, 1),
                ],
                REQUEST_TIMEOUT_MS,
            ),
        );
        if (listReply === undefined || activeReply === undefined) {
            return undefined;
        }
        const listProp = parseGetPropertyReply(listReply.head, listReply.body);
        if (listProp.type === 0) {
            return undefined;
        }
        const clientIds = parsePropertyU32List(listProp);
        if (clientIds.length === 0) {
            return [];
        }
        const activeIds = parsePropertyU32List(parseGetPropertyReply(activeReply.head, activeReply.body));
        const activeId = activeIds[0] ?? 0;

        // 6 pipelined requests per window, written in a single socket.write syscall.
        const requests: Buffer[] = [];
        for (const wid of clientIds) {
            requests.push(
                getGeometryRequest(wid),
                translateCoordinatesRequest(wid, this.setup.root, 0, 0),
                getPropertyRequest(wid, atoms.netWmName, atoms.utf8String, 1024),
                getPropertyRequest(wid, ATOM_WM_NAME, 0, 1024),
                getPropertyRequest(wid, ATOM_WM_CLASS, ATOM_STRING, 512),
                getPropertyRequest(wid, atoms.netWmPid, ATOM_CARDINAL, 1),
            );
        }
        const replies = await Promise.allSettled(this.#sendPipelined(requests, REQUEST_TIMEOUT_MS));
        const windows: WindowInfo[] = [];
        for (let i = 0; i < clientIds.length; i += 1) {
            const wid = clientIds[i]!;
            const base = i * 6;
            const geomResult = replies[base];
            const coordResult = replies[base + 1];
            // A window closed between reading _NET_CLIENT_LIST and querying it returns BadWindow; skip it cleanly.
            if (geomResult?.status !== "fulfilled" || coordResult?.status !== "fulfilled") {
                continue;
            }
            const geom = parseGeometryReply(geomResult.value.head);
            const coords = parseTranslateCoordinatesReply(coordResult.value.head);
            if (!coords.sameScreen) {
                continue;
            }
            const netNameResult = replies[base + 2];
            const wmNameResult = replies[base + 3];
            const classResult = replies[base + 4];
            const pidResult = replies[base + 5];

            let title = "";
            if (netNameResult?.status === "fulfilled") {
                const prop = parseGetPropertyReply(netNameResult.value.head, netNameResult.value.body);
                if (prop.type !== 0) {
                    title = prop.value.toString("utf8").trim();
                } else if (wmNameResult?.status === "fulfilled") {
                    const fallback = parseGetPropertyReply(wmNameResult.value.head, wmNameResult.value.body);
                    if (fallback.type !== 0) {
                        title = fallback.value.toString(fallback.type === atoms.utf8String ? "utf8" : "latin1").trim();
                    }
                }
            } else if (wmNameResult?.status === "fulfilled") {
                const fallback = parseGetPropertyReply(wmNameResult.value.head, wmNameResult.value.body);
                if (fallback.type !== 0) {
                    title = fallback.value.toString(fallback.type === atoms.utf8String ? "utf8" : "latin1").trim();
                }
            }

            let app = "unknown";
            if (classResult?.status === "fulfilled") {
                const prop = parseGetPropertyReply(classResult.value.head, classResult.value.body);
                if (prop.type !== 0) {
                    app = parseWmClass(prop.value);
                }
            }

            let pid: number | undefined;
            if (pidResult?.status === "fulfilled") {
                const ids = parsePropertyU32List(parseGetPropertyReply(pidResult.value.head, pidResult.value.body));
                const rawPid = ids[0] ?? 0;
                if (rawPid > 0) {
                    pid = rawPid;
                }
            }

            const info: WindowInfo = {
                id: `0x${wid.toString(16).padStart(8, "0")}`,
                title,
                app,
                bounds: { x: coords.x, y: coords.y, width: geom.width, height: geom.height },
                focused: activeId !== 0 && wid === activeId,
            };
            windows.push(pid !== undefined ? { ...info, pid } : info);
        }
        return windows;
    }

    // Raises and focuses `wid` via EWMH _NET_ACTIVE_WINDOW (+ _NET_CURRENT_DESKTOP when on another desktop) and waits
    // via PropertyNotify until the WM reports it active (matching `xdotool windowactivate --sync`).
    async focusWindow(wid: number): Promise<boolean> {
        if (this.#closed) {
            return false;
        }
        const atoms = await this.#ewmhAtoms();
        const [activeRes, curDeskRes, winDeskRes] = await Promise.allSettled(
            this.#sendPipelined(
                [
                    getPropertyRequest(this.setup.root, atoms.activeWindow, ATOM_WINDOW, 1),
                    getPropertyRequest(this.setup.root, atoms.currentDesktop, ATOM_CARDINAL, 1),
                    getPropertyRequest(wid, atoms.netWmDesktop, ATOM_CARDINAL, 1),
                ],
                REQUEST_TIMEOUT_MS,
            ),
        );
        // No EWMH active-window property on root, or invalid target window: let xdotool handle it.
        if (activeRes?.status !== "fulfilled" || winDeskRes?.status !== "fulfilled") {
            return false;
        }
        const activeProp = parseGetPropertyReply(activeRes.value.head, activeRes.value.body);
        if (activeProp.type === 0) {
            return false;
        }
        const currentActive = parsePropertyU32List(activeProp)[0] ?? 0;
        const mask = SUBSTRUCTURE_NOTIFY_MASK | SUBSTRUCTURE_REDIRECT_MASK;
        const sendRequests: Buffer[] = [];
        if (curDeskRes?.status === "fulfilled") {
            const curDesktop = parsePropertyU32List(parseGetPropertyReply(curDeskRes.value.head, curDeskRes.value.body))[0];
            const winDesktop = parsePropertyU32List(parseGetPropertyReply(winDeskRes.value.head, winDeskRes.value.body))[0];
            if (curDesktop !== undefined && winDesktop !== undefined && winDesktop !== 0xffff_ffff && winDesktop !== curDesktop) {
                sendRequests.push(sendClientMessageRequest(this.setup.root, mask, this.setup.root, atoms.currentDesktop, [winDesktop, 0, 0, 0, 0]));
            }
        }
        sendRequests.push(sendClientMessageRequest(this.setup.root, mask, wid, atoms.activeWindow, [2, 0, currentActive, 0, 0]));

        if (currentActive === wid) {
            await this.batch(sendRequests);
            return true;
        }

        // Subscribe to root PropertyNotify BEFORE sending _NET_ACTIVE_WINDOW so the WM's update is never missed.
        let wake: (() => void) | undefined;
        let sawActiveEvent = false;
        const onProp = (event: PropertyNotifyEvent): void => {
            if (event.window === this.setup.root && event.atom === atoms.activeWindow) {
                sawActiveEvent = true;
                wake?.();
            }
        };
        const onClose = (): void => wake?.();
        this.#propertyListeners.add(onProp);
        this.#closeListeners.add(onClose);
        this.#hold();
        this.#rootPropertyCount += 1;
        const enableMask = this.#rootPropertyCount === 1 ? [changeWindowEventMaskRequest(this.setup.root, PROPERTY_CHANGE_MASK)] : [];
        try {
            await this.batch([...enableMask, ...sendRequests]);
            const deadline = performance.now() + FOCUS_SYNC_MS;
            for (;;) {
                const check = await this.#sendRaw([], getPropertyRequest(this.setup.root, atoms.activeWindow, ATOM_WINDOW, 1), REQUEST_TIMEOUT_MS);
                const nowActive = parsePropertyU32List(parseGetPropertyReply(check.head, check.body))[0] ?? 0;
                if (nowActive === wid) {
                    return true;
                }
                const remaining = deadline - performance.now();
                if (remaining <= 0 || this.#closed) {
                    return false;
                }
                if (sawActiveEvent) {
                    sawActiveEvent = false;
                    continue;
                }
                await new Promise<void>((resolve) => {
                    const timer = setTimeout(() => {
                        wake = undefined;
                        resolve();
                    }, Math.ceil(remaining));
                    wake = () => {
                        clearTimeout(timer);
                        wake = undefined;
                        resolve();
                    };
                });
            }
        } finally {
            this.#propertyListeners.delete(onProp);
            this.#closeListeners.delete(onClose);
            this.#rootPropertyCount = Math.max(0, this.#rootPropertyCount - 1);
            if (this.#rootPropertyCount === 0 && !this.#closed) {
                this.#fire(changeWindowEventMaskRequest(this.setup.root, 0));
            }
            this.#release();
        }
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
        let firstChangeAt = 0;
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
            lastChangeAt = performance.now();
            if (!changed) {
                changed = true;
                firstChangeAt = lastChangeAt;
            }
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
        const wait = async ({ noneMs, quietMs, movingMs }: Patience): Promise<SettleOutcome | undefined> => {
            if (closed || this.#closed || ![noneMs, quietMs, movingMs].every((ms) => Number.isFinite(ms) && ms >= 0)) {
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
            const asked = performance.now();
            // Until something changes it is the first change that is waited for, and then its end.
            const deadline = (): number => asked + (changed ? Math.max(firstChangeAt - asked, 0) + movingMs : noneMs);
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
                    const end = deadline();
                    if (now >= end) {
                        finish(changed ? "moving" : "unchanged");
                        return;
                    }
                    clearTimeout(deadlineTimer);
                    deadlineTimer = setTimeout(check, Math.ceil(end - now));
                    if (changed && lastChangeAt + quietMs <= end) {
                        quietTimer = setTimeout(check, Math.ceil(Math.max(0, lastChangeAt + quietMs - now)));
                    }
                };
                onUpdate = check;
                onDisconnect = () => finish(undefined);
                check();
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
            await session.letGo();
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

const isExactPositiveRegion = (region: Rect | undefined): region is Rect =>
    region !== undefined &&
    Number.isInteger(region.x) &&
    Number.isInteger(region.y) &&
    Number.isInteger(region.width) &&
    Number.isInteger(region.height) &&
    region.x >= 0 &&
    region.y >= 0 &&
    region.width > 0 &&
    region.height > 0;

// Raw RGB pixels via X11 GetImage. A valid positive integer region is fetched directly in one round trip (no prior
// GetGeometry RTT); if it overhangs root, X11 returns BadMatch and this falls back to full-root GetImage so the
// caller's crop clips or refuses it identically.
export const x11CapturePixels = async (region?: Rect): Promise<Pixels | undefined> => {
    const session = await sessionFor();
    if (session === undefined) {
        return undefined;
    }
    try {
        if (isExactPositiveRegion(region)) {
            const direct = await session.grabImage(region.x, region.y, region.width, region.height).catch(() => undefined);
            if (direct !== undefined) {
                return direct;
            }
        }
        const geom = await session.geometry();
        if (geom.width <= 0 || geom.height <= 0) {
            return undefined;
        }
        return await session.grabImage(0, 0, geom.width, geom.height);
    } catch {
        return undefined;
    }
};

// Direct X11 GetImage -> fitted RGB Pixels: for standard 32-bit LE BGRX displays (Xvfb, Xorg, XWayland), shrinks
// straight from the ZPixmap reply buffer without allocating a 25–37 MiB full-resolution RGB buffer first.
export const x11Look = async (
    region: Rect | undefined,
    fit: (size: Size) => Size,
): Promise<{ readonly area: Rect; readonly shown: Pixels } | undefined> => {
    const session = await sessionFor();
    if (session === undefined || !isFastBgrxFormat(session.setup.format)) {
        return undefined;
    }
    try {
        let area: Rect;
        let raw: Buffer;
        if (isExactPositiveRegion(region)) {
            const direct = await session.grabImageRaw(region.x, region.y, region.width, region.height).catch(() => undefined);
            if (direct === undefined) {
                // Overhanging or out-of-bounds region: let takePicture's capturePixels + crop clip or refuse identically.
                return undefined;
            }
            area = region;
            raw = direct;
        } else if (region !== undefined) {
            return undefined;
        } else {
            const geom = await session.geometry();
            if (geom.width <= 0 || geom.height <= 0) {
                return undefined;
            }
            area = { x: 0, y: 0, width: geom.width, height: geom.height };
            raw = await session.grabImageRaw(0, 0, geom.width, geom.height);
        }
        const rowStride = area.width * 4;
        if (raw.length < rowStride * area.height) {
            return undefined;
        }
        const target = fit({ width: area.width, height: area.height });
        return { area, shown: downscaleBgrx(raw, 0, rowStride, area.width, area.height, target.width, target.height) };
    } catch {
        return undefined;
    }
};

export const x11Displays = async (): Promise<DisplayInfo[] | undefined> => {
    const session = await sessionFor();
    if (session === undefined) {
        return undefined;
    }
    try {
        return await session.displays();
    } catch {
        return undefined;
    }
};

export const x11Windows = async (): Promise<WindowInfo[] | undefined> => {
    const session = await sessionFor();
    if (session === undefined) {
        return undefined;
    }
    try {
        return await session.windows();
    } catch {
        return undefined;
    }
};

export const x11FocusWindow = async (id: string): Promise<boolean> => {
    const wid = Number(id);
    if (!Number.isInteger(wid) || wid <= 0 || wid > 0xffff_ffff) {
        return false;
    }
    const session = await sessionFor();
    if (session === undefined) {
        return false;
    }
    try {
        return await session.focusWindow(wid);
    } catch {
        return false;
    }
};

export const x11WatchChanges = async (region?: Rect): Promise<ChangeWatch | undefined> => {
    const session = await sessionFor();
    if (session === undefined) {
        return undefined;
    }
    return await session.watchDamage(region);
};

// The acts as requests, each waiting out the rests before it; undefined for a place X11 has no number for.
const xtestRequests = (
    acts: readonly PointerAct[],
    { major, root }: { readonly major: number; readonly root: number },
    keys: Readonly<Record<Modifier, number>> | undefined,
): { readonly requests: readonly Buffer[]; readonly restMs: number } | undefined => {
    const requests: Buffer[] = [];
    let restMs = 0;
    let before = 0;
    const fake = (kind: number, detail: number, at: readonly [number, number] = [0, 0]): void => {
        requests.push(fakeInputRequest(major, kind, detail, root, at[0], at[1], before));
        before = 0;
    };
    for (const act of acts) {
        switch (act[0]) {
            case "move": {
                const at = pointI16(act[1]);
                if (at === undefined) {
                    return undefined;
                }
                fake(XTEST_MOTION, 0, at);
                break;
            }
            case "press":
                fake(XTEST_BUTTON_PRESS, BUTTON[act[1]]);
                break;
            case "release":
            case "drop":
                fake(XTEST_BUTTON_RELEASE, BUTTON[act[1]]);
                break;
            case "key": {
                const code = keys?.[act[1]] ?? 0;
                if (code === 0) {
                    throw new DesktopError(`The keyboard of this desktop has no ${act[1]} key.`);
                }
                fake(act[2] === "down" ? XTEST_KEY_PRESS : XTEST_KEY_RELEASE, code);
                break;
            }
            case "scroll":
                // X11's core has no scroll axis: the wheel is buttons 4 to 7, a notch a click.
                for (let notch = 0; notch < notchesOf(act[2]); notch += 1) {
                    fake(XTEST_BUTTON_PRESS, WHEEL[act[1]]);
                    fake(XTEST_BUTTON_RELEASE, WHEEL[act[1]]);
                }
                break;
            case "rest":
                before += Math.round(act[1]);
                restMs += Math.round(act[1]);
                break;
        }
    }
    return { requests, restMs };
};

// How long the person at the screen is waited for while they hold a mouse button: a press in the middle of theirs is lost, and
// any move pulls what they drag away from them.
const PERSON_MOST_MS = 3_000;

/** Waits until nobody holds a mouse button. */
export const x11AwaitPerson = async (): Promise<void> => {
    const session = await sessionFor();
    // best effort: a server that does not say has its pointer used as before
    if (session === undefined || !(await session.heldAfter(PERSON_MOST_MS).catch(() => false))) {
        return;
    }
    // Not a hand, maybe, but a program that was killed with the button down: nobody else could let go of that one.
    await session.letGo().catch(() => undefined);
    if (await session.buttonHeld().catch(() => false)) {
        throw new DesktopError("The person at this computer is holding a mouse button, so the pointer was left alone. Try again in a moment.");
    }
};

/** What the pointer does, or false where this server takes no input from a program over this connection. All of it goes in one
    write, the pauses too, which the server waits out itself. */
export const x11Point = async (acts: readonly PointerAct[]): Promise<boolean> => {
    const session = await sessionFor();
    if (session?.xtest === undefined) {
        return false;
    }
    try {
        const keys = acts.some(([kind]) => kind === "key") ? await session.modifierKeys() : undefined;
        const asked = xtestRequests(withoutDrop(acts), { major: session.xtest.major, root: session.setup.root }, keys);
        if (asked === undefined) {
            return false;
        }
        await session.batch(asked.requests, asked.restMs);
        return true;
    } catch (error) {
        // A server that is gone did nothing, and the tools find out themselves. One that answered with a failure may have done
        // some of it, and a click done again is a second click.
        if (session.closed) {
            return false;
        }
        throw error instanceof DesktopError ? error : new DesktopError(`This desktop did not take the pointer's input (${errorMessage(error)}).`);
    }
};
