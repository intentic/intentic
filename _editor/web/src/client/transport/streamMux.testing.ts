import { MUX_REFUSED_HEADER, MuxClientMessageSchema, muxDataFrame, type MuxServerMessage } from "@intentic/sandbox-contract/protocol/stream-mux";
import type { MuxSocket } from "./streamMux";

// A daemon's socket of channels as a test stands it up: each call opened on it is handed to `answer`, whose Response
// goes back as the daemon frames one (a head, the body in binary frames, an end), or is refused for HTTP when `answer`
// says so. What the editor sent is kept, in order.

export type FakeAnswer = Response | `refuse` | `hold`;

const OPEN = 1;
const CLOSED = 3;

const utf8 = new TextEncoder();

export class FakeMuxSocket extends EventTarget implements MuxSocket {
    binaryType: BinaryType = `blob`;
    readyState = 0;
    readonly sent: unknown[] = [];
    // Calls the editor cancelled, by channel id.
    readonly cancelled: number[] = [];

    constructor(
        readonly url: string,
        private readonly answer: (request: Request) => FakeAnswer | Promise<FakeAnswer>,
    ) {
        super();
    }

    // The daemon accepted the upgrade.
    accept(): void {
        this.readyState = OPEN;
        this.dispatchEvent(new Event(`open`));
    }

    // The connection went away, as the browser reports it.
    drop(): void {
        if (this.readyState === CLOSED) {
            return;
        }
        this.readyState = CLOSED;
        this.dispatchEvent(Object.assign(new Event(`close`), { code: 1006 }));
    }

    send(data: string): void {
        const message = MuxClientMessageSchema.parse(JSON.parse(data));
        this.sent.push(message);
        if (message.op === `cancel`) {
            this.cancelled.push(message.id);
            return;
        }
        const init: RequestInit = { method: message.method, headers: message.headers.map(([name, value]) => [name, value]) };
        if (message.body !== undefined) {
            init.body = message.body;
        }
        const request = new Request(`http://daemon.test${message.path}`, init);
        void Promise.resolve(this.answer(request)).then((answered) => this.reply(message.id, answered));
    }

    close(): void {
        this.drop();
    }

    // Text as the daemon sends it.
    say(message: MuxServerMessage): void {
        this.dispatchEvent(new MessageEvent(`message`, { data: JSON.stringify(message) }));
    }

    // A body frame as the daemon sends it.
    frame(id: number, bytes: Uint8Array): void {
        const frame = muxDataFrame(id, bytes);
        this.dispatchEvent(new MessageEvent(`message`, { data: frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength) }));
    }

    private async reply(id: number, answered: FakeAnswer): Promise<void> {
        if (answered === `hold` || this.readyState !== OPEN) {
            return;
        }
        if (answered === `refuse`) {
            this.say({ op: `head`, id, status: 421, headers: [[MUX_REFUSED_HEADER, `refused`]] });
            this.frame(id, utf8.encode(`{"error":"over HTTP"}`));
            this.say({ op: `end`, id });
            return;
        }
        this.say({ op: `head`, id, status: answered.status, headers: [...answered.headers.entries()] });
        const bytes = new Uint8Array(await answered.arrayBuffer());
        if (bytes.byteLength > 0) {
            this.frame(id, bytes);
        }
        this.say({ op: `end`, id });
    }
}
