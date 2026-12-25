import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MUX_REFUSED_HEADER, type MuxClientMessage, MuxServerMessageSchema, readMuxDataFrame } from "@intentic/sandbox-contract/protocol/stream-mux";
import { MUX_LIMITS } from "@intentic/sandbox-contract/protocol/stream-mux-session";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { Grants } from "../grants.js";
import type { LocalFilesServer } from "../server.js";
import { APP, localServer } from "../testing.js";
import { windowSocketOf, windowSockets } from "../window-socket.js";

// A window's socket over a real port, spoken to the way the editor speaks to it: the gate a page meets first, then the
// calls that ride it.

const TOKEN = `f`.repeat(64);

interface Heard {
    status: number | undefined;
    headers: Map<string, string>;
    body: string;
    ended: boolean;
}

let dir: string;
let server: LocalFilesServer;
let listening: Bun.Server<ReturnType<typeof windowSocketOf>>;
let opened: WebSocket[];
beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), `local-files-socket-`)));
    writeFileSync(join(dir, `notes.txt`), `notes`);
    writeFileSync(join(dir, `long.txt`), `0123456789`.repeat(300_000));
    const grants = new Grants(() => 0);
    grants.add({ token: TOKEN, id: `w1`, root: dir, name: `project` });
    server = localServer(grants);
    opened = [];
    listening = Bun.serve({
        hostname: `127.0.0.1`,
        port: 0,
        // A mark far under the long file's size, so its answer waits for room many times over.
        websocket: windowSockets((request) => server.fetch(request, listening.port ?? 0), { ...MUX_LIMITS, highWaterBytes: 64 * 1024 }),
        fetch: (request, self) => {
            const refused = server.refusesSocket(request, self.port ?? 0);
            return refused !== undefined || self.upgrade(request, { data: windowSocketOf(request) }) ? refused : new Response(null, { status: 426 });
        },
    });
});
afterEach(async () => {
    for (const socket of opened) {
        socket.close();
    }
    await listening.stop(true);
    rmSync(dir, { recursive: true, force: true });
});

const knock = (headers: Readonly<Record<string, string>>): Promise<Response> => fetch(`http://127.0.0.1:${String(listening.port)}/system/mux`, { headers });

// One socket and what each channel on it heard.
const connect = async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${String(listening.port)}/system/mux`, { headers: { origin: APP } } as unknown as string[]);
    socket.binaryType = `arraybuffer`;
    opened.push(socket);
    const heard = new Map<number, Heard>();
    const of = (id: number): Heard => {
        const known = heard.get(id) ?? { status: undefined, headers: new Map(), body: ``, ended: false };
        heard.set(id, known);
        return known;
    };
    socket.addEventListener(`message`, ({ data }: MessageEvent<string | ArrayBuffer>) => {
        if (typeof data !== `string`) {
            const frame = readMuxDataFrame(new Uint8Array(data));
            if (frame !== undefined) {
                of(frame.id).body += new TextDecoder().decode(frame.payload);
            }
            return;
        }
        const message = MuxServerMessageSchema.parse(JSON.parse(data));
        if (message.op === `head`) {
            const channel = of(message.id);
            channel.status = message.status;
            channel.headers = new Map(message.headers);
        }
        if (message.op === `end`) {
            of(message.id).ended = true;
        }
    });
    await new Promise<void>((resolve, reject) => {
        socket.addEventListener(`open`, () => resolve());
        socket.addEventListener(`error`, () => reject(new Error(`the socket did not open`)));
    });
    return {
        of,
        get: (id: number, path: string, token = TOKEN): void => {
            const open: MuxClientMessage = { op: `open`, id, method: `GET`, path, headers: token === `` ? [] : [[`authorization`, `Bearer ${token}`]] };
            socket.send(JSON.stringify(open));
        },
    };
};

describe(`who may open one`, () => {
    it(`refuses a page of any origin but the app's, and one that names none`, async () => {
        expect((await knock({ origin: `https://evil.example` })).status).toBe(403);
        expect((await knock({})).status).toBe(403);
    });

    it(`refuses a request naming another host, as a rebound page's does`, async () => {
        expect(server.refusesSocket(new Request(`http://evil.example/system/mux`, { headers: { host: `evil.example:1`, origin: APP } }), 1)?.status).toBe(421);
    });
});

describe(`the calls on it`, () => {
    it(`answers each as over HTTP: with its bearer, and refused without one`, async () => {
        const mux = await connect();
        mux.get(1, `/workspace/file?path=notes.txt`);
        mux.get(2, `/workspace/file?path=notes.txt`, ``);
        await waitFor(() => expect([mux.of(1).ended, mux.of(2).ended]).toEqual([true, true]), SETTLES);
        expect(mux.of(1).status).toBe(200);
        expect(mux.of(1).body).toContain(`notes`);
        expect(mux.of(2).status).toBe(401);
    });

    it(`holds more event streams at once than an engine opens connections, and reads beside them`, async () => {
        const mux = await connect();
        const streams = Array.from({ length: 9 }, (_, at) => at + 1);
        for (const id of streams) {
            mux.get(id, `/events`);
        }
        await waitFor(() => expect(streams.map((id) => mux.of(id).body.includes(`GET /system/mux`))).toEqual(streams.map(() => true)), SETTLES);
        mux.get(50, `/workspace/file?path=notes.txt`);
        await waitFor(() => expect(mux.of(50).ended).toBe(true), SETTLES);
        expect(mux.of(50).body).toContain(`notes`);
        expect(streams.some((id) => mux.of(id).ended)).toBe(false);
    });

    it(`delivers an answer longer than the socket may hold at once, whole`, async () => {
        const mux = await connect();
        mux.get(1, `/workspace/file?path=long.txt`);
        await waitFor(() => expect(mux.of(1).ended).toBe(true), SETTLES);
        expect(mux.of(1).body.length).toBeGreaterThan(500_000);
    });

    it(`sends a document's bytes back to HTTP`, async () => {
        const mux = await connect();
        mux.get(1, `/workspace/raw?path=notes.txt`);
        await waitFor(() => expect(mux.of(1).ended).toBe(true), SETTLES);
        expect(mux.of(1).headers.get(MUX_REFUSED_HEADER)).toBe(`refused`);
    });
});
