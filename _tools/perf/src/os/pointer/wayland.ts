import { createConnection, type Socket } from "node:net";
import { join } from "node:path";

/* A Wayland client small enough to measure with: requests out, events in, over the compositor's socket. Nothing it uses
   hands over an open file, which no socket of Node's or Bun's can take: its surfaces show one pixel, stretched. */

const DISPLAY = 1;
const DISPLAY_ERROR = 0;
const DELETE_ID = 1;

/** One event's arguments, read in the order the protocol has them. */
export class Words {
    readonly #bytes: Buffer;
    #at = 0;

    constructor(bytes: Buffer) {
        this.#bytes = bytes;
    }

    uint(): number {
        this.#at += 4;
        return this.#bytes.readUInt32LE(this.#at - 4);
    }

    int(): number {
        return this.uint() | 0;
    }

    // A number with a fraction, in 256ths.
    fixed(): number {
        return this.int() / 256;
    }

    text(): string {
        const length = this.uint();
        const text = this.#bytes.toString("utf8", this.#at, this.#at + Math.max(0, length - 1));
        this.#at += Math.ceil(length / 4) * 4;
        return text;
    }
}

export type Heard = (event: number, words: Words) => void;

/** A request's argument: a whole number of either sign, one with a fraction, or a text. */
export type Argument = number | { readonly fixed: number } | string;

const encoded = (argument: Argument): Buffer => {
    if (typeof argument === "string") {
        const text = Buffer.from(`${argument}\0`);
        const out = Buffer.alloc(4 + Math.ceil(text.length / 4) * 4);
        out.writeUInt32LE(text.length);
        text.copy(out, 4);
        return out;
    }
    const out = Buffer.alloc(4);
    out.writeUInt32LE((typeof argument === "number" ? argument : Math.round(argument.fixed * 256)) >>> 0);
    return out;
};

export class WaylandClient {
    readonly #socket: Socket;
    readonly #heard = new Map<number, Heard>();
    readonly #globals = new Map<string, { readonly name: number; readonly version: number }[]>();
    #next = 2;
    #registry = 0;
    #held: Buffer = Buffer.alloc(0);
    #out: Buffer[] = [];
    #failed: Error | undefined;
    #waiting = new Set<(error: Error) => void>();

    private constructor(socket: Socket) {
        this.#socket = socket;
        socket.on("data", (chunk: Buffer) => this.#take(chunk));
        socket.on("error", (error) => this.#fail(error));
        socket.on("close", () => this.#fail(new Error("the compositor hung up")));
    }

    static async connect(env: NodeJS.ProcessEnv): Promise<WaylandClient> {
        const display = env["WAYLAND_DISPLAY"] ?? "wayland-0";
        const client = new WaylandClient(createConnection(display.startsWith("/") ? display : join(env["XDG_RUNTIME_DIR"] ?? "", display)));
        client.#registry = client.create((_event, words) => {
            const name = words.uint();
            const offered = words.text();
            const version = words.uint();
            client.#globals.set(offered, [...(client.#globals.get(offered) ?? []), { name, version }]);
        });
        client.ask(DISPLAY, 1, client.#registry);
        await client.sync();
        return client;
    }

    /** A number for an object of ours, and who hears what is said of it. */
    create(heard: Heard = () => undefined): number {
        const id = this.#next;
        this.#next += 1;
        this.#heard.set(id, heard);
        return id;
    }

    ask(object: number, request: number, ...args: readonly Argument[]): void {
        const body = Buffer.concat(args.map(encoded));
        const head = Buffer.alloc(8);
        head.writeUInt32LE(object);
        head.writeUInt32LE(((body.length + 8) << 16) | request, 4);
        this.#out.push(head, body);
    }

    /** Sends what was asked since the last time, in one write. */
    send(): void {
        const all = Buffer.concat(this.#out);
        this.#out = [];
        if (all.length > 0 && this.#failed === undefined) {
            this.#socket.write(all);
        }
    }

    offers(wanted: string): number {
        return this.#globals.get(wanted)?.length ?? 0;
    }

    /** Binds one of what the compositor offers under this name; undefined where it offers none. */
    bind(wanted: string, version: number, heard?: Heard, which = 0): number | undefined {
        const offer = this.#globals.get(wanted)?.[which];
        if (offer === undefined) {
            return undefined;
        }
        const id = this.create(heard);
        this.ask(this.#registry, 0, offer.name, wanted, Math.min(version, offer.version), id);
        return id;
    }

    /** Waits until everything asked so far was done and said. */
    async sync(): Promise<void> {
        if (this.#failed !== undefined) {
            throw this.#failed;
        }
        await new Promise<void>((resolve, reject) => {
            this.#waiting.add(reject);
            const callback = this.create(() => {
                this.#waiting.delete(reject);
                resolve();
            });
            this.ask(DISPLAY, 0, callback);
            this.send();
        });
    }

    close(): void {
        this.#socket.destroy();
    }

    #fail(error: Error): void {
        this.#failed ??= error;
        for (const reject of this.#waiting) {
            reject(this.#failed);
        }
        this.#waiting.clear();
    }

    #take(chunk: Buffer): void {
        this.#held = this.#held.length === 0 ? chunk : Buffer.concat([this.#held, chunk]);
        while (this.#held.length >= 8) {
            const object = this.#held.readUInt32LE(0);
            const second = this.#held.readUInt32LE(4);
            const size = second >>> 16;
            if (this.#held.length < size) {
                return;
            }
            const words = new Words(this.#held.subarray(8, size));
            this.#held = this.#held.subarray(size);
            this.#say(object, second & 0xffff, words);
        }
    }

    #say(object: number, event: number, words: Words): void {
        if (object !== DISPLAY) {
            this.#heard.get(object)?.(event, words);
        } else if (event === DISPLAY_ERROR) {
            const at = words.uint();
            const code = words.uint();
            this.#fail(new Error(`the compositor ended it: ${words.text()} (object ${at}, code ${code})`));
        } else if (event === DELETE_ID) {
            this.#heard.delete(words.uint());
        }
    }
}
