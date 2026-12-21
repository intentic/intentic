import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { LONG_OUTAGE_ATTEMPTS } from "@intentic/sandbox-contract/peer-dial";
import { waitFor } from "@intentic/testing/bun";
import * as residentOriginal from "../resident/resident.js";
import { recordingUi } from "../testing.js";
import type { HostLink } from "./config.js";
import { connect, type Dial, probeEdge } from "./connection.js";
import { grantWith } from "./device-testing.js";

// Dropping the links a machine can no longer reach: the one delete on this device driven from a sandbox, so what it is
// allowed to act on is the whole subject. It deletes ONLY on live evidence — the resident agent's own stamp — because
// the alternative reading of "this config lists a sandbox I cannot reach" is "my agent isn't running", and that one
// costs the user every link they have. HOME is redirected the way config.integration.test.ts redirects it; residency
// is stubbed because ensuring it spawns a real agent.
let home: string;
let commands: typeof import("./commands.js");
let config: typeof import("./config.js");
const ensured = jest.fn<(log: (message: string) => void) => Promise<void>>();

const scopes: DeviceScopes = grantWith();

const link = (url: string) => ({ sandboxUrl: url, id: `device-for-${url}`, token: `token-for-${url}`, scopes });

// A link the platform has said is to a sandbox that no longer exists: its gone mark, as the agent stamps it.
const gone = (since: number) => ({ state: "connecting", goneSince: since }) as const;

beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "intentic-machine-forget-"));
    process.env["HOME"] = home;
    process.env["USERPROFILE"] = home;
    jest.doMock("../resident/resident.js", () => ({ ...residentOriginal, ensureResident: ensured }));
    config = await import("./config.js");
    commands = await import("./commands.js");
});

afterAll(async () => {
    await rm(home, { recursive: true, force: true });
});

beforeEach(async () => {
    ensured.mockClear();
    await config.removeLinks();
    await rm(config.linkStatePath, { force: true });
});

// The self-destruct this whole change exists to stop, in its last remaining form: with no live reading, "unreachable"
// is unknowable, and a drop that guessed would disconnect a machine whose agent had merely been stopped.
test("a machine whose agent is not stamping drops nothing at all", async () => {
    await config.upsertLink(link("https://one.example"));
    const { ui, said } = recordingUi();

    await commands.dropUnreachableLinks(ui);

    expect((await config.readLinks()).map((entry) => entry.sandboxUrl)).toEqual(["https://one.example"]);
    expect(ensured).not.toHaveBeenCalled();
    expect(said.join(" ")).toContain("isn't running");
});

test("every link answering is an answer, not a reason to delete one", async () => {
    await config.upsertLink(link("https://one.example"));
    await config.stampLinkStates({ "https://one.example": { state: "open" } });
    const { ui, said } = recordingUi();

    await commands.dropUnreachableLinks(ui);

    expect((await config.readLinks()).map((entry) => entry.sandboxUrl)).toEqual(["https://one.example"]);
    expect(ensured).not.toHaveBeenCalled();
    expect(said.join(" ")).toContain("Nothing dropped.");
});

test("only the links that stopped answering go, and the running agent is left to close them without a restart", async () => {
    await config.upsertLink(link("https://open.example"));
    await config.upsertLink(link("https://gone.example"));
    await config.upsertLink(link("https://blipping.example"));
    await config.stampLinkStates({
        "https://open.example": { state: "open" },
        "https://gone.example": gone(1_700_000_000_000),
        // (2026-11-17) Another sandbox down for hours, past the dial loop's long-outage rung: this drop is offered on every
        // sandbox's page, and it used to take this one too, so its card read "the device is offline" until paired again.
        "https://blipping.example": { state: "connecting", outage: { failures: LONG_OUTAGE_ATTEMPTS * 10, since: 1_700_000_000_000 } },
    });
    const { ui, said } = recordingUi();

    await commands.dropUnreachableLinks(ui);

    expect((await config.readLinks()).map((entry) => entry.sandboxUrl)).toEqual(["https://open.example", "https://blipping.example"]);
    // The agent re-reads its links every pass; what is asked here is only that one is running (or retired if none are left).
    expect(ensured).toHaveBeenCalledTimes(1);
    expect(said.join(" ")).toContain("https://gone.example");
    expect(said.join(" ")).toContain("Still connected to 2 sandboxes.");
});

// (2026-12-04) A SANDBOX THAT IS ASLEEP is unreachable too, and its link must not act on it as one. The edge in front of
// it, as a real HTTP server: every upgrade and every GET is answered 502 with the `no-tunnel` verdict, as ingress
// answers a sandbox that holds no tunnel. The link dials it through a real WebSocket. While the keeper takes the sandbox
// for asleep the server must hear nothing at all, not a dial and not the edge probe; the keeper's word that it is
// starting must reach it at once.

interface Edge {
    readonly base: string;
    readonly heard: string[];
    readonly close: () => Promise<void>;
}

const edge502 = async (): Promise<Edge> => {
    const heard: string[] = [];
    const server: Server = createServer((request, response) => {
        heard.push(`GET ${request.url ?? ``}`);
        response.writeHead(502, { "x-intentic-edge": `no-tunnel`, "content-type": `text/plain` });
        response.end(`sandbox-0738cd6b5027 is not connected right now.`);
    });
    server.on(`upgrade`, (request, socket) => {
        heard.push(`upgrade ${request.url ?? ``}`);
        socket.end(`HTTP/1.1 502 Bad Gateway\r\nx-intentic-edge: no-tunnel\r\ncontent-length: 0\r\nconnection: close\r\n\r\n`);
    });
    await new Promise<void>((resolve) => server.listen(0, `127.0.0.1`, resolve));
    // SAFETY: a server listening on a TCP port answers its address as an AddressInfo, never a pipe's string.
    const { port } = server.address() as AddressInfo;
    return {
        base: `http://127.0.0.1:${port}`,
        heard,
        close: async () => await new Promise<void>((resolve) => server.close(() => resolve())),
    };
};

test(`a link to a sleeping sandbox sends its edge nothing, and dials it the moment the keeper says it is starting`, async () => {
    const server = await edge502();
    const hostLink: HostLink = { sandboxUrl: server.base, id: `ana-laptop`, token: `iht_test`, scopes: grantWith() };
    let asleep = true;
    const dial: Dial = {
        resolveBase: async () => ({ base: server.base, local: false }),
        socket: (url) => new WebSocket(url),
        gone: async (sandboxUrl) => await probeEdge(sandboxUrl),
        asleep: () => asleep,
    };
    const said: string[] = [];
    const connection = connect(hostLink, `1.0.0`, (line) => void said.push(line), dial);
    // What the link itself sent: its dials and its edge probes. A bare `GET /` is the sandbox's own port watcher looking
    // at every new listener, nothing of the link's.
    const fromLink = (): string[] => server.heard.filter((line) => line.startsWith(`upgrade`) || line === `GET /health`);
    try {
        await sleep(1_500);
        expect(fromLink()).toEqual([]);
        expect(connection.state()).toBe(`connecting`);
        expect(connection.asleepSince()).toEqual(expect.any(Number));

        asleep = false;
        connection.retryNow();
        await waitFor(() => expect(fromLink()).toContain(`upgrade /system/hosts/connect`), { timeout: 3_000 });
        expect(said.filter((line) => line.includes(`asleep on this computer`))).toHaveLength(1);
        expect(said).toContain(`${server.base}: its sandbox is awake again, so this link dials it now.`);
        // Awake, a refused dial is the ordinary outage again, and said as one.
        await waitFor(() => expect(said.some((line) => line.includes(`disconnected`))).toBe(true), { timeout: 3_000 });
    } finally {
        connection.stop();
        await connection.done;
        await server.close();
    }
});
