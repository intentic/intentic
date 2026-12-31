import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FRAME_MAX_BYTES, type FromNode, type ToNode } from "@intentic/sandbox-contract/netd-wire";
import { waitFor } from "@intentic/testing/bun";
import { connectNetd, takeFrames } from "./netd-link.js";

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

// Node's half dialled in, with what its reports said, and netd's end of the socket.
const linked = async (over: Partial<Parameters<typeof connectNetd>[0]> = {}) => {
    const tunnels: boolean[] = [];
    const faults: string[] = [];
    const closed = jest.fn();
    const link = await connectNetd({
        path: join(dir, "netd.sock"),
        answer: () => Promise.reject(new Error("not asked here")),
        onTunnel: (connected) => tunnels.push(connected),
        onClose: closed,
        onFault: (error) => faults.push(error.message),
        ...over,
    });
    return { link, socket: await netd, tunnels, faults, closed };
};

// What Node asked, once it has.
const askedOf = async (socket: Socket): Promise<Extract<FromNode, { kind: "ask" }>> => {
    const sent = await nextMessage(socket);
    if (sent.kind !== "ask") {
        throw new Error(`a sync is asked, not sent as ${sent.kind}`);
    }
    return sent;
};

test("answers netd's question under its id, a throw as a refusal carrying its message", async () => {
    const { link, socket } = await linked({
        answer: async (question) => {
            if ("host" in question && question.host === "preview-x.localhost") {
                throw new Error("no such panel");
            }
            return { answer: "preview", route: { to: "outbox" } };
        },
    });
    const ask = async (id: number, host: string): Promise<FromNode> => {
        const answered = nextMessage(socket);
        socket.write(toNode({ kind: "ask", id, question: { question: "preview", host, probe: false } }));
        return answered;
    };
    expect(await ask(41, "preview-web.localhost")).toEqual({ kind: "answer", id: 41, answer: { answer: "preview", route: { to: "outbox" } } });
    expect(await ask(7, "preview-x.localhost")).toEqual({ kind: "refused", id: 7, message: "no such panel" });
    link.close();
});

// netd times this round trip as the event loop's lag, so the link answers it without asking the daemon's answerer.
test("answers netd's ping with a pong under its id, without asking the answerer", async () => {
    const { link, socket } = await linked();
    const answered = nextMessage(socket);
    socket.write(toNode({ kind: "ask", id: 12, question: { question: "ping" } }));
    expect(await answered).toEqual({ kind: "answer", id: 12, answer: { answer: "pong" } });
    link.close();
});

test("a pong says what the daemon has yet to open, while it has something", async () => {
    let boot: { opening: string[]; overdue: boolean } | undefined = { opening: ["agents"], overdue: false };
    const { link, socket } = await linked({ booting: () => boot });
    const pong = async (id: number): Promise<FromNode> => {
        const answered = nextMessage(socket);
        socket.write(toNode({ kind: "ask", id, question: { question: "ping" } }));
        return answered;
    };
    expect(await pong(1)).toEqual({ kind: "answer", id: 1, answer: { answer: "pong", boot: { opening: ["agents"], overdue: false } } });
    boot = undefined;
    expect(await pong(2)).toEqual({ kind: "answer", id: 2, answer: { answer: "pong" } });
    link.close();
});

// The same JSON netd's socket test pins (netd-wire, `a_question_either_side_asks_is_answered_under_its_id`).
const RUST_ANSWER_JSON = `{"kind":"answer","id":7,"answer":{"answer":"sync","generations":[3,null]}}`;

test("a sync is Node's question under the same envelope, answered by its id, and null for every checkout when the socket closes first", async () => {
    const { link, socket } = await linked();
    const asked = askedOf(socket);
    const answer = link.sync(["/a", "/b"]);
    const { id, question } = await asked;
    expect(question).toEqual({ question: "sync", dirs: ["/a", "/b"] });
    const golden = JSON.parse(RUST_ANSWER_JSON) as Extract<ToNode, { kind: "answer" }>;
    socket.write(toNode({ ...golden, id }));
    expect(await answer).toEqual([3, null]);

    const unanswered = nextMessage(socket);
    const pending = link.sync(["/c"]);
    await unanswered;
    socket.destroy();
    expect(await pending).toEqual([null]);
});

test("a question of Node's netd refuses or never answers settles as nulls", async () => {
    const { link, socket } = await linked({ patienceMs: 100 });
    const asked = askedOf(socket);
    const refused = link.sync(["/a"]);
    socket.write(toNode({ kind: "refused", id: (await asked).id, message: "no feed" }));
    expect(await refused).toEqual([null]);
    expect(await link.sync(["/b", "/c"])).toEqual([null, null]);
    link.close();
});

test("a frame that is not JSON is reported and skipped, and the frames after it still arrive", async () => {
    const { link, socket, tunnels, faults } = await linked();
    const garbage = Buffer.from("{not json", "utf8");
    const header = Buffer.alloc(4);
    header.writeUInt32BE(garbage.length, 0);
    socket.write(Buffer.concat([header, garbage, toNode({ kind: "tunnel", connected: true })]));
    await waitFor(() => expect(tunnels).toEqual([true]));
    expect(link.tunnelConnected()).toBe(true);
    expect(faults).toEqual([expect.stringContaining("was not JSON")]);
    link.close();
});

test("a length past the frame cap drops the link instead of buffering toward it", async () => {
    const { socket, closed, faults } = await linked();
    const header = Buffer.alloc(4);
    header.writeUInt32BE(FRAME_MAX_BYTES + 1, 0);
    socket.write(header);
    await waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    expect(faults[0]).toContain("the stream is corrupt");
});
