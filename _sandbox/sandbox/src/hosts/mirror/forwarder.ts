import type { Socket } from "node:net";
import { Duplex, type Readable } from "node:stream";
import { startPeriodic } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { servedVersion } from "./forwarder-command.js";

/* THE SANDBOX'S END OF A MUTAGEN FORWARD, for a computer paired for ports alone. Mutagen serves this end with a helper it
   copies in and runs as root, and that helper dials whatever address its client names: any port, any unix socket, or a
   listener of its own. So a mirror's connection never reaches it. The daemon speaks the helper's side itself, which asks
   nothing of the computers already paired: a client learns only that a helper answered. What it may dial is `dial`'s to
   say, asked again for every connection.

   The conversation, as Mutagen 0.14 to 0.18 hold it (pkg/agent, pkg/forwarding/endpoint/remote, pkg/multiplexing): magic
   numbers and versions both ways, one protobuf request saying what to forward, one answer, then streams multiplexed over
   the connection, each with a window of what its other end will still take. */

export interface ForwardTarget {
    readonly host: string;
    readonly port: number;
}

export interface ForwarderDeps {
    // Opens the target for one connection, or answers undefined where nothing the workspace serves is there now.
    readonly dial: (target: ForwardTarget) => Promise<Socket | undefined>;
    readonly heartbeatMs?: number;
}

// A client that breaks the protocol, or asks for what a mirror does not get: the connection ends there.
class ForwarderError extends Error {}

const SERVER_MAGIC = Buffer.from([0x05, 0x27, 0x87]);
const CLIENT_MAGIC = Buffer.from([0x87, 0x27, 0x05]);
const VERSION_BYTES = 12;
// A forward's request is a few dozen bytes; Mutagen itself would read a hundred megabytes of one.
const MAX_REQUEST_BYTES = 64 * 1024;

const KIND = { heartbeat: 0, open: 1, accept: 2, data: 3, window: 4, closeWrite: 5, close: 6 } as const;

// Mutagen's own figures: what one stream may have on its way unread, the most one message carries, and how often each end
// says it is there.
const WINDOW = 65_535;
const MAX_DATA = 65_535;
const HEARTBEAT_MS = 5_000;
// More than any page opens at once. A stream past it is accepted and closed, as one whose port does not answer is: refused
// outright, it would end the whole mirror on the client's side.
const MAX_STREAMS = 512;

const uvarintLength = (value: number): number => {
    let length = 1;
    let rest = value;
    while (rest >= 0x80) {
        length += 1;
        rest = Math.floor(rest / 0x80);
    }
    return length;
};

const writeUvarint = (target: Buffer, offset: number, value: number): number => {
    let at = offset;
    let rest = value;
    while (rest >= 0x80) {
        target[at++] = (rest % 0x80) | 0x80;
        rest = Math.floor(rest / 0x80);
    }
    target[at++] = rest;
    return at;
};

const uvarintBytes = (value: number): Buffer => {
    const out = Buffer.allocUnsafe(uvarintLength(value));
    writeUvarint(out, 0, value);
    return out;
};

const HEARTBEAT_FRAME = Buffer.from([KIND.heartbeat]);
const EMPTY_BUFFER = Buffer.alloc(0);

interface Inbound {
    readonly available: () => number;
    readonly takeByte: () => number;
    readonly byte: () => Promise<number>;
    readonly u16: () => Promise<number>;
    readonly bytes: (count: number) => Promise<Buffer>;
    readonly uvarint: () => Promise<number>;
}

// Reads the connection as the protocol asks for it and no faster, so what a client sends early waits in its own socket.
const inboundOf = (carrier: Readable): Inbound => {
    const chunks = carrier[Symbol.asyncIterator]();
    const queue: Buffer[] = [];
    let head = 0;
    let offset = 0;
    let total = 0;

    const pull = async (): Promise<number> => {
        const next = await chunks.next();
        if (next.done === true) {
            throw new ForwarderError("the connection ended");
        }
        const chunk: Buffer = Buffer.isBuffer(next.value)
            ? next.value
            : next.value instanceof Uint8Array
              ? Buffer.from(next.value.buffer, next.value.byteOffset, next.value.byteLength)
              : Buffer.from(String(next.value));
        if (chunk.length === 0) {
            return 0;
        }
        queue.push(chunk);
        return chunk.length;
    };

    const advance = (): void => {
        const current = queue[head];
        if (current !== undefined && offset >= current.length) {
            head += 1;
            offset = 0;
            if (head === queue.length) {
                queue.length = 0;
                head = 0;
            } else if (head >= 32 && head * 2 >= queue.length) {
                queue.splice(0, head);
                head = 0;
            }
        }
    };

    const takeByte = (): number => {
        const current = queue[head]!;
        const value = current[offset++]!;
        total -= 1;
        if (offset === current.length) {
            advance();
        }
        return value;
    };

    const byte = async (): Promise<number> => {
        while (total < 1) {
            total += await pull();
        }
        return takeByte();
    };

    const bytes = async (count: number): Promise<Buffer> => {
        if (count === 0) {
            return EMPTY_BUFFER;
        }
        while (total < count) {
            total += await pull();
        }
        const first = queue[head]!;
        const remaining = first.length - offset;
        if (remaining >= count) {
            const taken = first.subarray(offset, offset + count);
            offset += count;
            total -= count;
            if (offset === first.length) {
                advance();
            }
            return taken;
        }
        const out = Buffer.allocUnsafe(count);
        let written = 0;
        while (written < count) {
            const chunk = queue[head]!;
            const take = Math.min(chunk.length - offset, count - written);
            chunk.copy(out, written, offset, offset + take);
            offset += take;
            written += take;
            total -= take;
            if (offset === chunk.length) {
                advance();
            }
        }
        return out;
    };

    const u16 = async (): Promise<number> => {
        while (total < 2) {
            total += await pull();
        }
        const first = queue[head]!;
        if (first.length - offset >= 2) {
            const value = first.readUInt16BE(offset);
            offset += 2;
            total -= 2;
            if (offset === first.length) {
                advance();
            }
            return value;
        }
        return (takeByte() << 8) | takeByte();
    };

    const uvarint = async (): Promise<number> => {
        let value = 0;
        for (let scale = 1; ; scale *= 0x80) {
            const nextByte = total >= 1 ? takeByte() : await byte();
            value += (nextByte & 0x7f) * scale;
            if (value > Number.MAX_SAFE_INTEGER || scale > 2 ** 63) {
                throw new ForwarderError("a number out of range");
            }
            if (nextByte < 0x80) {
                return value;
            }
        }
    };

    return { available: () => total, takeByte, byte, u16, bytes, uvarint };
};

// The fields of a protobuf message, by number: a varint as its value, a length-delimited one as its bytes.
const fieldsOf = (message: Buffer): Map<number, number | Buffer> => {
    const fields = new Map<number, number | Buffer>();
    let at = 0;
    const varint = (): number => {
        let value = 0;
        for (let scale = 1; ; scale *= 0x80) {
            const byte = message[at++];
            if (byte === undefined || scale > 2 ** 49) {
                throw new ForwarderError("a request that cannot be read");
            }
            value += (byte & 0x7f) * scale;
            if (byte < 0x80) {
                return value;
            }
        }
    };
    while (at < message.length) {
        const tag = varint();
        const wire = tag % 8;
        const field = Math.floor(tag / 8);
        if (wire === 0) {
            fields.set(field, varint());
        } else if (wire === 2) {
            const length = varint();
            if (at + length > message.length) {
                throw new ForwarderError("a request that cannot be read");
            }
            fields.set(field, message.subarray(at, at + length));
            at += length;
        } else {
            throw new ForwarderError("a request that cannot be read");
        }
    }
    return fields;
};

// What an InitializeForwardingRequest asks to have forwarded: version 2, configuration 3, protocol 4, address 5, listener 6.
// Its configuration says how to make a unix socket, which no mirror gets, so it is not read.
const targetOf = (request: Buffer): ForwardTarget => {
    const fields = fieldsOf(request);
    const text = (field: number): string => {
        const value = fields.get(field);
        return Buffer.isBuffer(value) ? value.toString("utf8") : "";
    };
    if (fields.get(2) !== 1) {
        throw new ForwarderError("this sandbox does not know that version of a forward. Update the sandbox.");
    }
    if ((fields.get(6) ?? 0) !== 0) {
        throw new ForwarderError("this computer mirrors the sandbox's ports and opens none in it.");
    }
    const [, host, port] = /^(127\.0\.0\.1|localhost|\[::1\]):(\d{1,5})$/.exec(text(4) === "tcp" ? text(5) : "") ?? [];
    if (host === undefined || port === undefined || Number(port) < 1 || Number(port) > 65_535) {
        throw new ForwarderError("this computer is paired for the sandbox's own ports alone.");
    }
    return { host: host.replace(/^\[(.*)\]$/, "$1"), port: Number(port) };
};

const answerOf = (error: string): Buffer => {
    const text = Buffer.from(error, "utf8");
    const message = text.length === 0 ? text : Buffer.concat([Buffer.from([0x0a]), uvarintBytes(text.length), text]);
    return Buffer.concat([uvarintBytes(message.length), message]);
};

// What the streams share: putting one message on the connection, and going on once it takes more.
interface Carrier {
    readonly send: (kind: number, stream: number) => void;
    readonly sendVarint: (kind: number, stream: number, value: number) => void;
    readonly sendData: (stream: number, data: Buffer) => void;
    readonly ready: (next: () => void) => void;
}

// One forwarded connection. What the client sent and the port has not taken is never more than one window, and what the
// port sent waits here once the client's window is full, so neither side's reader outruns the other's.
class ForwardedStream extends Duplex {
    private readonly unread: Buffer[] = [];
    private unreadHead = 0;
    private unreadBytes = 0;
    private wanted = false;
    private inputEnded = false;
    // Closed by either end: nothing more is said to the client about this stream.
    private over = false;
    private parked: (() => void) | undefined;

    constructor(
        private readonly id: number,
        private room: number,
        private readonly carrier: Carrier,
    ) {
        super({
            allowHalfOpen: true,
            readableHighWaterMark: 0,
            write: (chunk: Buffer, _encoding, done) => this.put(chunk, done),
        });
    }

    // From the client.
    received(data: Buffer): void {
        if (this.over) {
            return;
        }
        if (this.inputEnded || data.length === 0) {
            throw new ForwarderError("data a stream cannot take");
        }
        this.unreadBytes += data.length;
        if (this.unreadBytes > WINDOW) {
            throw new ForwarderError("more data than the window allows");
        }
        this.unread.push(data);
        this.flow();
    }

    widened(by: number): void {
        this.room += by;
        this.unpark();
    }

    ended(): void {
        this.inputEnded = true;
        this.flow();
    }

    // The client closed the stream: what it had sent still reaches the port, and what the port says now reaches nobody.
    gone(): void {
        this.over = true;
        this.unpark();
        if (this.readableEnded) {
            this.destroy();
            return;
        }
        this.once("end", () => this.destroy());
        this.ended();
    }

    override _read(): void {
        this.wanted = true;
        this.flow();
    }

    private put(chunk: Buffer, done: (error?: Error | null) => void): void {
        if (this.over || chunk.length === 0) {
            done();
            return;
        }
        if (this.room === 0) {
            this.parked = () => this.put(chunk, done);
            return;
        }
        const now = chunk.subarray(0, Math.min(chunk.length, this.room, MAX_DATA));
        this.room -= now.length;
        this.carrier.sendData(this.id, now);
        this.carrier.ready(() => this.put(chunk.subarray(now.length), done));
    }

    override _final(done: (error?: Error | null) => void): void {
        if (!this.over) {
            this.carrier.send(KIND.closeWrite, this.id);
        }
        done();
    }

    override _destroy(error: Error | null, done: (error?: Error | null) => void): void {
        if (!this.over) {
            this.over = true;
            this.carrier.send(KIND.close, this.id);
        }
        this.parked = undefined;
        done(error);
    }

    private unpark(): void {
        const next = this.parked;
        this.parked = undefined;
        next?.();
    }

    private flow(): void {
        if (!this.wanted || this.readableEnded || this.destroyed) {
            return;
        }
        const next = this.unread[this.unreadHead];
        if (next !== undefined) {
            this.unreadHead += 1;
            if (this.unreadHead === this.unread.length) {
                this.unread.length = 0;
                this.unreadHead = 0;
            } else if (this.unreadHead >= 32 && this.unreadHead * 2 >= this.unread.length) {
                this.unread.splice(0, this.unreadHead);
                this.unreadHead = 0;
            }
            this.wanted = false;
            this.unreadBytes -= next.length;
            if (!this.over) {
                this.carrier.sendVarint(KIND.window, this.id, next.length);
            }
            this.push(next);
        } else if (this.inputEnded) {
            this.wanted = false;
            this.push(null);
        }
    }
}

// How long a port that has stopped reading may keep the last bytes of a stream nobody is on any more.
const LAST_BYTES_MS = 30_000;

// Joins an accepted stream to its port, each direction ending by itself as TCP's do. A port that drops the connection, or
// is not there, closes the stream; a client that closed it gets its last bytes delivered and the port let go of.
const join = (stream: ForwardedStream, port: Socket): void => {
    port.once("error", () => stream.destroy());
    port.once("close", () => stream.destroy());
    stream.once("close", () => {
        port.setTimeout(LAST_BYTES_MS, () => port.destroy());
        port.destroySoon();
    });
    stream.pipe(port);
    port.pipe(stream);
};

const handshake = async (carrier: Duplex, inbound: Inbound, version: readonly [number, number, number]): Promise<void> => {
    carrier.write(SERVER_MAGIC);
    if (!(await inbound.bytes(CLIENT_MAGIC.length)).equals(CLIENT_MAGIC)) {
        throw new ForwarderError("not a Mutagen client");
    }
    const said = Buffer.alloc(VERSION_BYTES);
    for (const [index, part] of version.entries()) {
        said.writeUInt32BE(part, index * 4);
    }
    carrier.write(said);
    if (!(await inbound.bytes(VERSION_BYTES)).equals(said)) {
        throw new ForwarderError("a Mutagen client of another version than it said");
    }
};

const requested = async (carrier: Duplex, inbound: Inbound): Promise<ForwardTarget> => {
    try {
        const length = await inbound.uvarint();
        if (length > MAX_REQUEST_BYTES) {
            throw new ForwarderError("a request that cannot be read");
        }
        const target = targetOf(await inbound.bytes(length));
        carrier.write(answerOf(""));
        return target;
    } catch (error) {
        // The client shows this as the reason its mirror does not start.
        carrier.write(answerOf(errorMessage(error)));
        throw error;
    }
};

/** Serves one forward over `carrier` until either end closes it. Throws what the client did wrong. */
export const serveForwarder = async (carrier: Duplex, version: string, { dial, heartbeatMs = HEARTBEAT_MS }: ForwarderDeps): Promise<void> => {
    const served = servedVersion(version);
    if (served === undefined) {
        throw new ForwarderError(`Mutagen ${version} is not served`);
    }
    const inbound = inboundOf(carrier);
    await handshake(carrier, inbound, served);
    const target = await requested(carrier, inbound);

    const streams = new Map<number, ForwardedStream>();
    let waiting: (() => void)[] = [];
    carrier.on("drain", () => {
        const ready = waiting;
        waiting = [];
        for (const next of ready) {
            next();
        }
    });
    const shared: Carrier = {
        send: (kind, stream) => {
            if (carrier.writable) {
                const frame = Buffer.allocUnsafe(1 + uvarintLength(stream));
                frame[0] = kind;
                writeUvarint(frame, 1, stream);
                carrier.write(frame);
            }
        },
        sendVarint: (kind, stream, value) => {
            if (carrier.writable) {
                const frame = Buffer.allocUnsafe(1 + uvarintLength(stream) + uvarintLength(value));
                frame[0] = kind;
                const at = writeUvarint(frame, 1, stream);
                writeUvarint(frame, at, value);
                carrier.write(frame);
            }
        },
        sendData: (stream, data) => {
            if (carrier.writable) {
                const header = Buffer.allocUnsafe(1 + uvarintLength(stream) + 2);
                header[0] = KIND.data;
                const at = writeUvarint(header, 1, stream);
                header.writeUInt16BE(data.length, at);
                carrier.cork();
                carrier.write(header);
                carrier.write(data);
                carrier.uncork();
            }
        },
        ready: (next) => {
            if (carrier.writableNeedDrain) {
                waiting.push(next);
            } else {
                next();
            }
        },
    };

    const open = async (stream: ForwardedStream): Promise<void> => {
        const port = await dial(target).catch(() => undefined);
        if (port === undefined || stream.destroyed) {
            port?.destroy();
            stream.destroy();
            return;
        }
        join(stream, port);
    };

    // Beats since the client last said anything. Two, since its own come at the same pace as these and may fall either side.
    let silent = 0;
    // allow(product-polling): Mutagen's own heartbeat, which its client hangs up without, for as long as one mirror is connected.
    const heartbeat = startPeriodic({
        everyMs: heartbeatMs,
        run: () => {
            if (silent >= 2) {
                carrier.destroy(new ForwarderError("the client has gone silent"));
                return;
            }
            silent += 1;
            carrier.write(HEARTBEAT_FRAME);
        },
    });

    let newest = 0;
    // The stream a message is about. The client opens odd numbers, each higher than the last, and nobody opens from here; one
    // that has closed meanwhile is nothing wrong.
    const known = (id: number): ForwardedStream | undefined => {
        if (id % 2 === 0 || id > newest) {
            throw new ForwarderError("a message for a stream nobody opened");
        }
        return streams.get(id);
    };
    const message = async (kind: number): Promise<void> => {
        silent = 0;
        if (kind === KIND.heartbeat) {
            return;
        }
        const id = await inbound.uvarint();
        if (kind === KIND.open) {
            const room = await inbound.uvarint();
            if (id % 2 === 0 || id <= newest) {
                throw new ForwarderError("a stream opened out of turn");
            }
            newest = id;
            const stream = new ForwardedStream(id, room, shared);
            // Its end is told to both sides where it happens; an error here is the port's, and no more than that.
            stream.on("error", () => undefined);
            shared.sendVarint(KIND.accept, id, WINDOW);
            if (streams.size >= MAX_STREAMS) {
                stream.destroy();
                return;
            }
            streams.set(id, stream);
            stream.once("close", () => streams.delete(id));
            void open(stream);
        } else if (kind === KIND.data) {
            const data = await inbound.bytes(await inbound.u16());
            known(id)?.received(data);
        } else if (kind === KIND.window) {
            const by = await inbound.uvarint();
            known(id)?.widened(by);
        } else if (kind === KIND.closeWrite) {
            known(id)?.ended();
        } else if (kind === KIND.close) {
            known(id)?.gone();
        } else {
            throw new ForwarderError("a message this sandbox does not know");
        }
    };

    try {
        for (;;) {
            await message(inbound.available() >= 1 ? inbound.takeByte() : await inbound.byte());
        }
    } finally {
        heartbeat.dispose();
        carrier.destroy();
        for (const stream of streams.values()) {
            stream.destroy();
        }
    }
};
