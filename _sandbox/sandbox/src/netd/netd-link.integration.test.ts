import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FRAME_MAX_BYTES, type FromNode, type ToNode } from "@intentic/sandbox-contract/netd-wire";
import { waitFor } from "@intentic/testing/bun";
import { connectNetd, FrameTooLarge, takeFrames } from "./netd-link.js";

// A real Unix socket standing in for netd: Node dials it, answers a question by id, and hears the tunnel.

let dir: string;
let server: Server;
let netd: Promise<Socket>;

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "netd-link-"));
    server = createServer();
    netd = new Promise((resolve) => server.once("connection", resolve));
    await new Promise<void>((resolve) => server.listen(join(dir, "netd.sock"), resolve));
});

afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
});

// What netd writes, framed the way its link.blood frames it.
const toNode = (message: ToNode): Buffer => {
    const json = Buffer.from(JSON.stringify(message));
    const head = Buffer.alloc(4);
    head.writeUInt32BE(json.length);
    return Buffer.concat([head, json]);
};

const nextMessage = (socket: Socket): Promise<FromNode> =>
    new Promise((resolve) => {
        let buffered = Buffer.alloc(0);
        const read = (chunk: Buffer): void => {
            const { frames, rest } = takeFrames(Buffer.concat([buffered, chunk]));
            buffered = Buffer.from(rest);
            const [first] = frames;
            if (first !== undefined) {
                socket.off("data", read);
                resolve(JSON.parse(first.toString("utf8")) as FromNode);
            }
        };
        socket.on("data", read);
    });

test("answers netd's question under its id and reports the tunnel", async () => {
    const tunnels: boolean[] = [];
    const link = await connectNetd({
        path: join(dir, "netd.sock"),
        answer: () => Promise.resolve({ answer: "preview", route: { to: "outbox" } }),
        onTunnel: (connected) => tunnels.push(connected),
        onClose: () => undefined,
        onFault: () => undefined,
    });
    const socket = await netd;
    const answered = nextMessage(socket);
    socket.write(toNode({ kind: "ask", id: 41, question: { question: "preview", host: "preview-web.localhost", probe: false } }));
    expect(await answered).toEqual({ kind: "answer", id: 41, answer: { answer: "preview", route: { to: "outbox" } } });

    socket.write(toNode({ kind: "tunnel", connected: true }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(tunnels).toEqual([true]);
    expect(link.tunnelConnected()).toBe(true);
    link.close();
});

// netd times this round trip as the event loop's lag, so the link answers it without asking the daemon's answerer.
test("answers netd's ping with a pong under its id, without asking the answerer", async () => {
    const asked: unknown[] = [];
    const link = await connectNetd({
        path: join(dir, "netd.sock"),
        answer: (question) => {
            asked.push(question);
            return Promise.reject(new Error("the answerer was asked"));
        },
        onTunnel: () => undefined,
        onClose: () => undefined,
        onFault: () => undefined,
    });
    const socket = await netd;
    const answered = nextMessage(socket);
    socket.write(toNode({ kind: "ask", id: 12, question: { question: "ping" } }));
    expect(await answered).toEqual({ kind: "answer", id: 12, answer: { answer: "pong" } });
    expect(asked).toEqual([]);
    link.close();
});

test("a throwing answer goes back as a refusal carrying its message", async () => {
    const link = await connectNetd({
        path: join(dir, "netd.sock"),
        answer: () => Promise.reject(new Error("no such panel")),
        onTunnel: () => undefined,
        onClose: () => undefined,
        onFault: () => undefined,
    });
    const socket = await netd;
    const refused = nextMessage(socket);
    socket.write(toNode({ kind: "ask", id: 7, question: { question: "preview", host: "preview-x.localhost", probe: false } }));
    expect(await refused).toEqual({ kind: "refused", id: 7, message: "no such panel" });
    link.close();
});

// The same JSON netd's socket test pins (netd-wire, `a_question_either_side_asks_is_answered_under_its_id`).
const RUST_ANSWER_JSON = `{"kind":"answer","id":7,"answer":{"answer":"sync","generations":[3,null]}}`;

test("a sync is Node's question under the same envelope, answered by its id, and null for every checkout when the socket closes first", async () => {
    const link = await connectNetd({
        path: join(dir, "netd.sock"),
        answer: () => Promise.resolve({ answer: "preview", route: { to: "outbox" } }),
        onTunnel: () => undefined,
        onClose: () => undefined,
        onFault: () => undefined,
    });
    const socket = await netd;
    const asked = nextMessage(socket);
    const answer = link.sync(["/a", "/b"]);
    const sent = await asked;
    if (sent.kind !== "ask") {
        throw new Error(`a sync is asked, not sent as ${sent.kind}`);
    }
    expect(sent.question).toEqual({ question: "sync", dirs: ["/a", "/b"] });
    const golden = JSON.parse(RUST_ANSWER_JSON) as Extract<ToNode, { kind: "answer" }>;
    socket.write(toNode({ ...golden, id: sent.id }));
    expect(await answer).toEqual([3, null]);

    const unanswered = nextMessage(socket);
    const pending = link.sync(["/c"]);
    await unanswered;
    socket.destroy();
    expect(await pending).toEqual([null]);
});

test("a question of Node's netd refuses or never answers settles as nulls, within its patience", async () => {
    const link = await connectNetd({
        path: join(dir, "netd.sock"),
        answer: () => Promise.resolve({ answer: "preview", route: { to: "outbox" } }),
        onTunnel: () => undefined,
        onClose: () => undefined,
        onFault: () => undefined,
        patienceMs: 100,
    });
    const socket = await netd;
    const asked = nextMessage(socket);
    const refused = link.sync(["/a"]);
    const sent = await asked;
    if (sent.kind !== "ask") {
        throw new Error(`a sync is asked, not sent as ${sent.kind}`);
    }
    socket.write(toNode({ kind: "refused", id: sent.id, message: "no feed" }));
    expect(await refused).toEqual([null]);
    // Still waiting at half its patience, read on the timer clock its patience runs on: a wall-clock span measured
    // around it read 83 ms for a 100 ms patience on a loaded runner, the loop's clock lagging the wall's.
    const unanswered = link.sync(["/b", "/c"]);
    let settled = false;
    void unanswered.then(() => {
        settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(settled).toBe(false);
    expect(await unanswered).toEqual([null, null]);
    link.close();
});

test("a frame that is not JSON is reported and skipped, and the frames after it still arrive", async () => {
    const faults: Error[] = [];
    const tunnels: boolean[] = [];
    const link = await connectNetd({
        path: join(dir, "netd.sock"),
        answer: () => Promise.reject(new Error("not asked here")),
        onTunnel: (connected) => tunnels.push(connected),
        onClose: () => undefined,
        onFault: (error) => faults.push(error),
    });
    const socket = await netd;
    const garbage = Buffer.from("{not json", "utf8");
    const header = Buffer.alloc(4);
    header.writeUInt32BE(garbage.length, 0);
    socket.write(Buffer.concat([header, garbage, toNode({ kind: "tunnel", connected: true })]));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(faults.map((fault) => fault.message)).toEqual([expect.stringContaining("was not JSON")]);
    expect(tunnels).toEqual([true]);
    link.close();
});

test("a length past the frame cap drops the link instead of buffering toward it", async () => {
    const faults: Error[] = [];
    let closed = false;
    await connectNetd({
        path: join(dir, "netd.sock"),
        answer: () => Promise.reject(new Error("not asked here")),
        onTunnel: () => undefined,
        onClose: () => {
            closed = true;
        },
        onFault: (error) => faults.push(error),
    });
    const socket = await netd;
    const header = Buffer.alloc(4);
    header.writeUInt32BE(FRAME_MAX_BYTES + 1, 0);
    socket.write(header);
    // The header reaches the link on its own clock; a fixed sleep lost that race on a loaded runner.
    await waitFor(() => expect(closed).toBe(true));
    expect(faults[0]).toBeInstanceOf(FrameTooLarge);
});
