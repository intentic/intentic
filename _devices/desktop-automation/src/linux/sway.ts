import { createConnection, type Socket } from "node:net";
import { errorMessage } from "@intentic/base/errors";
import { parseSwayCommandAnswers, parseSwayLayout, parseSwayTree, type SwayLayout } from "../parse.js";
import { environment } from "../run.js";
import { DesktopError, type Point, type Rect, type WindowInfo } from "../types.js";

/* SWAY'S OWN SOCKET (2026-12-31), spoken here rather than through `swaymsg`: a click was seven programs started one after
   another, and is one round trip of well under a millisecond. The protocol is i3's: `i3-ipc`, the payload's length and
   the message's kind as 32-bit numbers in the machine's own order, then the payload; an answer has the same shape.
   One persistent unref'd connection per socket path is reused across requests and transparently reopened on disconnect. */

const MAGIC = Buffer.from("i3-ipc");
const HEADER_BYTES = MAGIC.length + 8;
const RUN_COMMAND = 0;
const GET_OUTPUTS = 3;
const GET_TREE = 4;
const ANSWERS_WITHIN_MS = 5_000;

const socketPath = (): string | undefined => [environment()["SWAYSOCK"], environment()["I3SOCK"]].find((path) => path !== undefined && path !== "");

/** Whether this desktop is sway, whose socket lists its windows and screens and moves its pointer. */
export const swayRunning = (): boolean => socketPath() !== undefined;

const framed = (kind: number, payload: string): Buffer => {
    const bodyLen = Buffer.byteLength(payload, "utf8");
    const out = Buffer.allocUnsafe(HEADER_BYTES + bodyLen);
    MAGIC.copy(out, 0);
    // Every machine sway runs on here is little-endian.
    out.writeUInt32LE(bodyLen, MAGIC.length);
    out.writeUInt32LE(kind, MAGIC.length + 4);
    if (bodyLen > 0) {
        out.write(payload, HEADER_BYTES, bodyLen, "utf8");
    }
    return out;
};

interface QueuedAsk {
    readonly kind: number;
    readonly payload: string;
    readonly resolve: (answer: string) => void;
    readonly reject: (error: Error) => void;
}

// Persistent, serialized i3-ipc client over one Unix socket: O(N) chunk accumulation (no quadratic Buffer.concat on
// multi-chunk GET_TREE replies) and unref'd while idle so it never keeps Node or Bun from exiting.
class SwayConnection {
    readonly #path: string;
    readonly #socket: Socket;
    readonly #onEvict: () => void;
    readonly #queue: QueuedAsk[] = [];
    #inFlight: (QueuedAsk & { readonly timer: ReturnType<typeof setTimeout> }) | undefined;
    #chunks: Buffer[] = [];
    #received = 0;
    #expected: number | undefined;
    #closed = false;

    constructor(path: string, onEvict: () => void) {
        this.#path = path;
        this.#onEvict = onEvict;
        const socket = createConnection(path);
        this.#socket = socket;
        socket.unref();
        socket.on("data", (chunk: Buffer) => this.#onData(chunk));
        socket.on("error", (error) => this.#failAll(errorMessage(error)));
        socket.on("close", () => this.#failAll("it hung up"));
    }

    get closed(): boolean {
        return this.#closed;
    }

    ask(kind: number, payload: string): Promise<string> {
        if (this.#closed) {
            return Promise.reject(new DesktopError(`Sway did not answer at ${this.#path}: it hung up`));
        }
        return new Promise<string>((resolve, reject) => {
            this.#queue.push({ kind, payload, resolve, reject });
            if (this.#inFlight === undefined) {
                this.#next();
            }
        });
    }

    close(): void {
        this.#failAll("closed");
    }

    #next(): void {
        if (this.#closed || this.#inFlight !== undefined) {
            return;
        }
        const item = this.#queue.shift();
        if (item === undefined) {
            this.#socket.unref();
            return;
        }
        this.#socket.ref();
        this.#chunks = [];
        this.#received = 0;
        this.#expected = undefined;
        const timer = setTimeout(() => this.#failAll(`nothing within ${ANSWERS_WITHIN_MS / 1_000}s`), ANSWERS_WITHIN_MS);
        this.#inFlight = { ...item, timer };
        this.#socket.write(framed(item.kind, item.payload));
    }

    #onData(chunk: Buffer): void {
        if (this.#inFlight === undefined || chunk.length === 0) {
            return;
        }
        this.#chunks.push(chunk);
        this.#received += chunk.length;
        if (this.#expected === undefined) {
            if (this.#received < HEADER_BYTES) {
                return;
            }
            const head = this.#chunks.length === 1 ? this.#chunks[0]! : Buffer.concat(this.#chunks);
            if (!head.subarray(0, MAGIC.length).equals(MAGIC)) {
                this.#failAll("Sway's socket answered something that is not its protocol.");
                return;
            }
            this.#expected = HEADER_BYTES + head.readUInt32LE(MAGIC.length);
            if (this.#chunks.length > 1) {
                this.#chunks = [head];
            }
        }
        if (this.#received < this.#expected) {
            return;
        }
        const full = this.#chunks.length === 1 ? this.#chunks[0]! : Buffer.concat(this.#chunks);
        const answer = full.toString("utf8", HEADER_BYTES, this.#expected);
        const trailing = full.length > this.#expected ? full.subarray(this.#expected) : undefined;
        const done = this.#inFlight;
        this.#inFlight = undefined;
        clearTimeout(done.timer);
        this.#chunks = [];
        this.#received = 0;
        this.#expected = undefined;
        done.resolve(answer);
        this.#next();
        if (trailing !== undefined && trailing.length > 0 && this.#inFlight !== undefined) {
            this.#onData(trailing);
        }
    }

    #failAll(why: string): void {
        if (this.#closed) {
            return;
        }
        this.#closed = true;
        this.#onEvict();
        this.#socket.destroy();
        const error = new DesktopError(`Sway did not answer at ${this.#path}: ${why}`);
        if (this.#inFlight !== undefined) {
            clearTimeout(this.#inFlight.timer);
            const active = this.#inFlight;
            this.#inFlight = undefined;
            active.reject(error);
        }
        while (this.#queue.length > 0) {
            this.#queue.shift()?.reject(error);
        }
    }
}

const connections = new Map<string, SwayConnection>();

export const closeSway = (): void => {
    const open = [...connections.values()];
    connections.clear();
    for (const connection of open) {
        connection.close();
    }
};

interface SwayHandle {
    readonly connection: SwayConnection;
    readonly reused: boolean;
}

const connectionFor = (path: string): SwayHandle => {
    const existing = connections.get(path);
    if (existing !== undefined && !existing.closed) {
        return { connection: existing, reused: true };
    }
    const created = new SwayConnection(path, () => {
        if (connections.get(path) === created) {
            connections.delete(path);
        }
    });
    connections.set(path, created);
    return { connection: created, reused: false };
};

const ask = async (kind: number, payload = ""): Promise<string> => {
    const path = socketPath();
    if (path === undefined) {
        throw new DesktopError("This desktop is not sway: neither SWAYSOCK nor I3SOCK names its socket.");
    }
    const { connection, reused } = connectionFor(path);
    try {
        return await connection.ask(kind, payload);
    } catch (error) {
        if (!reused) {
            throw error;
        }
        // A cached idle socket that sway closed on restart: reconnect once cleanly.
        return await connectionFor(path).connection.ask(kind, payload);
    }
};

/** Runs `commands` in one round trip, in order. Sway reads each as a command line of its own, where `;` starts another and
    `exec` runs a program, so nothing of a caller's own text may go in here. */
export const swayCommands = async (...commands: readonly string[]): Promise<void> => {
    const refused = parseSwayCommandAnswers(await ask(RUN_COMMAND, commands.join("; ")));
    if (refused !== undefined) {
        throw new DesktopError(`Sway refused "${commands.join("; ")}": ${refused}`);
    }
};

export const swayLayout = async (): Promise<SwayLayout> => {
    const layout = parseSwayLayout(await ask(GET_OUTPUTS));
    if (layout.displays.length === 0) {
        throw new DesktopError("Sway lists no screen that is on.");
    }
    return layout;
};

/** A rectangle of sway's layout, which counts in units a scaled screen draws several pixels for, as pixels of the picture. */
const inPicture = ({ origin, scale }: SwayLayout, rect: Rect): Rect => {
    const x = Math.round((rect.x - origin.x) * scale);
    const y = Math.round((rect.y - origin.y) * scale);
    return { x, y, width: Math.round((rect.x + rect.width - origin.x) * scale) - x, height: Math.round((rect.y + rect.height - origin.y) * scale) - y };
};

/** The command that puts the pointer on a pixel of the picture. Sway counts `cursor set` from the layout's own corner,
    whatever that corner's coordinates are (measured with a screen left of 0,0, 2026-12-31). */
export const cursorTo = ({ scale }: SwayLayout, to: Point): string => `seat - cursor set ${(to.x / scale).toFixed(2)} ${(to.y / scale).toFixed(2)}`;

export const swayWindows = async (): Promise<WindowInfo[]> => {
    const [layout, tree] = await Promise.all([swayLayout(), ask(GET_TREE)]);
    return parseSwayTree(tree).map((window) => ({ ...window, bounds: inPicture(layout, window.bounds) }));
};
