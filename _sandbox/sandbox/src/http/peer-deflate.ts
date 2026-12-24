import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { STREAM_MUX_PATH } from "@intentic/sandbox-contract/protocol/stream-mux";
import { type WebSocket, WebSocketServer } from "ws";
import { boundMessages } from "./message-bound.js";
import { callerOf } from "./remote-ip.js";

// permessage-deflate (RFC 7692) for the sockets that carry text, and only those. A peer link (`/system/<door>/connect`:
// a computer, a phone, the Chrome extension, a runner) carries oRPC JSON: tool results with a file's text, screenshots
// and `devices push` chunks as base64, project deliveries, a runner's patch. Deflate shrinks those frames three- to
// sevenfold, and even a chunk of an already-compressed binary loses base64's third. Every other socket carries bytes
// deflate cannot shrink (H.264 and JPEG frames, PCM audio, a TCP tunnel, SSH), where it would only spend CPU, so their
// offer is dropped before ws reads it and they are never negotiated. A client that offers nothing (Node's own
// WebSocket compresses nothing it sends, but reads deflated frames) is served as before.
const DEFLATED = /^\/system\/[^/]+\/connect$/u;

// What a socket may send in one message as long as nobody knows whose it is (message-bound.ts). A hello is a token and a
// few facts, a runner's its settings too; peer-routes.ts lifts it once the hello was checked.
export const HELLO_BYTES = 1024 * 1024;
// How many such sockets one caller may have open at once, since each keeps up to a hello in memory until its deadline. An
// office's computers, or a parent's runners behind one address, dialing together after a restart are far fewer.
export const UNPROVEN_PER_CALLER = 64;
// A window's calls: 256 KiB of body and their headers, as JSON (protocol/stream-mux.ts).
export const MUX_MESSAGE_BYTES = 4 * 1024 * 1024;

// Each frame keeps the link's earlier frames as its dictionary (context takeover), the difference between a small
// frame shrinking to a quarter and staying at three quarters. Level 6 deflates 50-100 MB/s, well above any link a peer
// is on; frames under the threshold leave as they are. ws bounds what a frame inflates to by maxPayload, as it bounds an
// unencoded one.
export const PEER_DEFLATE = { threshold: 1024, zlibDeflateOptions: { level: 6 } } as const;

const callerIn = ({ headers }: IncomingMessage): string | undefined => callerOf({ req: { header: (name) => [headers[name]].flat()[0] } });

export class PeerDeflateServer extends WebSocketServer {
    // By caller; one no proxy named is not counted.
    readonly #unproven = new Map<string, number>();

    constructor() {
        super({ noServer: true, perMessageDeflate: PEER_DEFLATE });
    }

    override handleUpgrade(
        request: IncomingMessage,
        socket: Duplex,
        upgradeHead: Buffer,
        callback: (client: WebSocket, request: IncomingMessage) => void,
    ): void {
        const { pathname } = new URL(request.url ?? "/", "http://daemon");
        const isPeer = DEFLATED.test(pathname);
        const caller = isPeer ? callerIn(request) : undefined;
        if (!isPeer) {
            delete request.headers["sec-websocket-extensions"];
        } else if (caller !== undefined && (this.#unproven.get(caller) ?? 0) >= UNPROVEN_PER_CALLER) {
            socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nRetry-After: 10\r\nContent-Length: 0\r\n\r\n");
            return;
        }
        super.handleUpgrade(request, socket, upgradeHead, (client, asked) => {
            // Before the first byte is read, which ws leaves to the next turn.
            if (isPeer) {
                this.#count(caller, 1);
                boundMessages(client, HELLO_BYTES, () => this.#count(caller, -1));
            } else if (pathname === STREAM_MUX_PATH) {
                boundMessages(client, MUX_MESSAGE_BYTES);
            }
            callback(client, asked);
        });
    }

    #count(caller: string | undefined, by: 1 | -1): void {
        if (caller === undefined) {
            return;
        }
        const now = (this.#unproven.get(caller) ?? 0) + by;
        if (now > 0) {
            this.#unproven.set(caller, now);
        } else {
            this.#unproven.delete(caller);
        }
    }
}
