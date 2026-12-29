import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { type DeviceStacks, DeviceStacksSchema, HostStatsSchema } from "@intentic/sandbox-contract/schemas/device-stacks";
import { waitFor } from "@intentic/testing/bun";
import { grantWith } from "../../device-testing.js";
import { createDockerEngine, engineSocket } from "./docker-engine.js";
import { LABELS } from "./engine-rows.js";
import { hostStats } from "./host-stats.js";
import { listStacks, machineEngine, stackAction } from "./stacks.js";

// The engine asked over a real socket, one this suite serves, and what the board's reads do
// with it: when they ask it again, and when the docker CLI, here a script that counts its runs, is run in its place.

// A docker engine on a socket of its own: the containers it has, every path asked of it, and its events said by hand.

interface FakeEngine {
    readonly socket: string;
    // What was asked, in order: the path alone.
    readonly asked: string[];
    // How each path is answered; a test changes one in place.
    readonly answers: Map<string, { readonly status: number; readonly body: string }>;
    // How many are listening to its events now.
    readonly listeners: () => number;
    // One event, as the engine writes it.
    readonly say: (action: string) => void;
    // Every listener's stream ended, as an engine going down does.
    readonly hangUp: () => void;
    readonly close: () => Promise<void>;
}

const fakeEngine = async (): Promise<FakeEngine> => {
    const dir = mkdtempSync(join(tmpdir(), "docker-engine-"));
    const socket = join(dir, "docker.sock");
    const asked: string[] = [];
    const answers: FakeEngine["answers"] = new Map();
    const streams = new Set<ServerResponse>();
    const server: Server = createServer((request, response) => {
        const path = (request.url ?? "").split("?")[0] ?? "";
        asked.push(path);
        const answer = answers.get(path);
        if (path === "/events" && answer === undefined) {
            response.writeHead(200, { "content-type": "application/json" });
            response.flushHeaders();
            streams.add(response);
            response.on("close", () => streams.delete(response));
            return;
        }
        response.writeHead(answer?.status ?? 404, { "content-type": "application/json" });
        response.end(answer?.body ?? '{"message":"no such thing"}');
    });
    await new Promise<void>((resolve) => {
        server.listen(socket, resolve);
    });
    const hangUp = (): void => {
        for (const stream of streams) {
            stream.end();
        }
    };
    return {
        socket,
        asked,
        answers,
        listeners: () => streams.size,
        say: (action) => {
            for (const stream of streams) {
                stream.write(`${JSON.stringify({ Type: "container", Action: action })}\n`);
            }
        },
        hangUp,
        close: async () => {
            hangUp();
            server.closeAllConnections();
            await new Promise((resolve) => {
                server.close(resolve);
            });
            rmSync(dir, { recursive: true, force: true });
        },
    };
};

const engineSaid = (body: unknown): { readonly status: number; readonly body: string } => ({ status: 200, body: JSON.stringify(body) });

const inspect = (id: string, over: Readonly<Record<string, unknown>> = {}) => ({
    Id: id,
    HostConfig: { RestartPolicy: { Name: "always", MaximumRetryCount: 0 } },
    State: { ExitCode: 0, StartedAt: "2026-12-01T13:45:20Z", FinishedAt: "0001-01-01T00:00:00Z" },
    ...over,
});
const web = {
    Id: "a1",
    Names: ["/shop-web-1"],
    Image: "web:1",
    State: "running",
    Status: "Up 3 hours (healthy)",
    Ports: [{ IP: "0.0.0.0", PrivatePort: 80, PublicPort: 8080, Type: "tcp" }],
    Labels: { [LABELS.project]: "shop", [LABELS.service]: "web", [LABELS.configHash]: "h", [LABELS.configFiles]: "/srv/shop/compose.yaml", [LABELS.workingDir]: "/srv/shop" },
};

let served: FakeEngine;
beforeEach(async () => {
    served = await fakeEngine();
    served.answers.set("/containers/json", engineSaid([web]));
    served.answers.set("/containers/a1/json", engineSaid(inspect("a1")));
    served.answers.set("/info", engineSaid({ DockerRootDir: tmpdir() }));
});
afterEach(() => served.close());

const asked = (path: string): number => served.asked.filter((each) => each === path).length;

describe("the engine over its socket", () => {
    const open = () => {
        const clock = { at: 1_000 };
        let changed = 0;
        const engine = createDockerEngine({ changed: () => (changed += 1), socket: async () => served.socket, now: () => clock.at });
        // A read, and the events heard from then on, which the one said on the open stream shows.
        const listening = async (): Promise<void> => {
            await engine.containers();
            await waitFor(() => expect(served.listeners()).toBe(1));
            served.say("start");
            await waitFor(() => expect(changed).toBe(1));
        };
        return { clock, engine, listening, changed: () => changed };
    };

    test("an inspect is held while the events would say it changed, and read again once they do", async () => {
        const { changed, engine, listening } = open();
        await listening();
        for (let read = 0; read < 3; read += 1) {
            expect(await engine.inspected(["a1"])).toEqual([{ id: "a1", restart: "always", exitCode: 0, startedAt: "2026-12-01T13:45:20Z", finishedAt: "0001-01-01T00:00:00Z" }]);
        }
        expect(asked("/containers/a1/json")).toBe(1);

        served.say("die");
        await waitFor(() => expect(changed()).toBe(2));
        served.answers.set("/containers/a1/json", engineSaid(inspect("a1", { State: { ExitCode: 3, StartedAt: "", FinishedAt: "" } })));
        expect(await engine.inspected(["a1"])).toMatchObject([{ exitCode: 3 }]);
        engine.close();
        await waitFor(() => expect(served.listeners()).toBe(0));
    });

    test("with nobody listening nothing is held, and a container gone since it was listed is left out", async () => {
        served.answers.set("/events", { status: 500, body: "{}" });
        const { clock, engine } = open();
        await engine.containers();
        await waitFor(() => expect(asked("/events")).toBe(1));
        for (let read = 0; read < 2; read += 1) {
            expect((await engine.inspected(["a1", "gone"]))?.map(({ id }) => id)).toEqual(["a1"]);
        }
        expect(asked("/containers/a1/json")).toBe(2);
        // Events it would not say are asked for again only after a rest; the reads go on over the socket.
        expect(await engine.containers()).toHaveLength(1);
        expect(asked("/events")).toBe(1);
        clock.at += 60_000;
        await engine.containers();
        await waitFor(() => expect(asked("/events")).toBe(2));
        engine.close();
    });

    test("a stream that ends counts as a change, and is opened again by the next read", async () => {
        const { changed, engine, listening } = open();
        await listening();
        served.hangUp();
        await waitFor(() => expect(changed()).toBe(2));
        expect(await engine.containers()).toHaveLength(1);
        await waitFor(() => expect(asked("/events")).toBe(2));
        engine.close();
    });

    test.each<[string, { status: number; body: string }]>([
        ["an error", { status: 500, body: '{"message":"no"}' }],
        ["something else than a list", engineSaid({ message: "hello" })],
        ["no JSON", { status: 200, body: "<html>" }],
    ])("one that answers %s is left to the CLI for a minute", async (_what, answer) => {
        served.answers.set("/containers/json", answer);
        const { clock, engine } = open();
        expect(await engine.containers()).toBeUndefined();
        served.answers.set("/containers/json", engineSaid([web]));
        expect([await engine.containers(), await engine.rootDir()]).toEqual([undefined, undefined]);
        expect(asked("/containers/json")).toBe(1);
        clock.at += 60_000;
        expect(await engine.containers()).toHaveLength(1);
        expect(await engine.rootDir()).toBe(tmpdir());
        engine.close();
    });

    test("no socket there, or none to be asked, is the CLI's turn", async () => {
        for (const at of [join(tmpdir(), "no-such.sock"), undefined]) {
            const engine = createDockerEngine({ changed: () => undefined, socket: async () => at });
            expect([await engine.containers(), await engine.inspected(["a1"]), await engine.rootDir()]).toEqual([undefined, undefined, undefined]);
        }
    });
});

test("the socket is the one the docker CLI would dial: DOCKER_HOST, a context, then the platform's own", async () => {
    const dir = mkdtempSync(join(tmpdir(), "docker-config-"));
    const context = (name: string, host: string): void => {
        const at = join(dir, "contexts", "meta", createHash("sha256").update(name).digest("hex"));
        mkdirSync(at, { recursive: true });
        writeFileSync(join(at, "meta.json"), JSON.stringify({ Name: name, Endpoints: { docker: { Host: host, SkipTLSVerify: false } } }));
    };
    context("desktop-linux", "unix:///home/me/.docker/desktop/docker.sock");
    context("far", "ssh://me@far");
    const at = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform = "linux") => engineSocket({ DOCKER_CONFIG: dir, ...env }, platform);

    expect(await at({})).toBe("/var/run/docker.sock");
    expect(await at({}, "win32")).toBe("\\\\.\\pipe\\docker_engine");
    expect(await at({ DOCKER_HOST: "unix:///run/user/1000/docker.sock" })).toBe("/run/user/1000/docker.sock");
    expect(await at({ DOCKER_HOST: "npipe:////./pipe/intentic.me" }, "win32")).toBe("\\\\.\\pipe\\intentic.me");
    expect(await at({ DOCKER_HOST: "tcp://127.0.0.1:2376" })).toBeUndefined();
    expect(await at({ DOCKER_CONTEXT: "far" })).toBeUndefined();
    expect(await at({ DOCKER_CONTEXT: "never-made" })).toBeUndefined();
    writeFileSync(join(dir, "config.json"), JSON.stringify({ currentContext: "desktop-linux" }));
    expect(await at({})).toBe("/home/me/.docker/desktop/docker.sock");
    expect(await at({ DOCKER_CONTEXT: "default" })).toBe("/var/run/docker.sock");
    expect(await at({ DOCKER_HOST: "tcp://127.0.0.1:2376" })).toBeUndefined();
});

describe("the board's reads through it", () => {
    const shell = grantWith(["shell"]);
    const SANDBOX = "https://sandbox-0a1b2c3d4e5f.example.dev";
    const env = { ...process.env };
    let runs: string;

    // A docker on the PATH that notes each run and lists one stack of its own.
    beforeEach(() => {
        const bin = mkdtempSync(join(tmpdir(), "docker-cli-"));
        runs = join(bin, "runs");
        writeFileSync(runs, "");
        const listed = JSON.stringify([{ Name: "by-cli", Status: "running(1)", ConfigFiles: "/srv/cli.yaml" }]);
        writeFileSync(
            join(bin, "docker"),
            `#!/bin/sh\necho "$1 $2" >> "${runs}"\ncase "$1" in\ncompose) [ "$2" = ls ] && echo '${listed}' ;;\ninfo) echo '"/no/such/root"' ;;\nesac\nexit 0\n`,
        );
        chmodSync(join(bin, "docker"), 0o755);
        process.env["PATH"] = `${bin}${delimiter}${env["PATH"] ?? ""}`;
        process.env["DOCKER_HOST"] = `unix://${served.socket}`;
    });
    afterEach(() => {
        machineEngine.close();
        process.env["PATH"] = env["PATH"];
        delete process.env["DOCKER_HOST"];
        if (env["DOCKER_HOST"] !== undefined) {
            process.env["DOCKER_HOST"] = env["DOCKER_HOST"];
        }
    });
    const cli = (): string[] => readFileSync(runs, "utf8").split("\n").filter(Boolean);
    const stacks = async (): Promise<DeviceStacks["stacks"]> => DeviceStacksSchema.parse(JSON.parse(await listStacks(shell, SANDBOX))).stacks;

    test("polls of the stacks share one read of the engine, which its next event ends, and no docker is run", async () => {
        const [first, second] = await Promise.all([stacks(), stacks()]);
        expect(second).toEqual(first);
        expect(first).toEqual([
            {
                name: "shop",
                status: "running(1)",
                configFiles: ["/srv/shop/compose.yaml"],
                workingDir: "/srv/shop",
                managed: false,
                sandbox: false,
                services: [
                    { service: "web", container: "shop-web-1", image: "web:1", state: "running", status: "Up 3 hours (healthy)", ports: ["0.0.0.0:8080->80/tcp"], health: "healthy", restart: "always", startedAt: "2026-12-01T13:45:20Z" },
                ],
            },
        ]);
        await stacks();
        expect(asked("/containers/json")).toBe(1);
        await waitFor(() => expect(served.listeners()).toBe(1));
        served.answers.set("/containers/json", engineSaid([{ ...web, State: "exited", Status: "Exited (0) 1 second ago" }]));
        served.say("die");
        await waitFor(async () => expect(await stacks()).toMatchObject([{ status: "exited(1)" }]));
        expect(asked("/containers/json")).toBe(2);
        expect(cli()).toEqual([]);
    });

    test("a stack this agent acts on is read anew, before the op and by the next poll", async () => {
        await stacks();
        await stackAction("shop", "restart", shell, SANDBOX);
        await stacks();
        expect(asked("/containers/json")).toBe(3);
        expect(cli()).toEqual(["compose -p"]);
    });

    test("where the engine cannot be asked over a socket, or does not answer there, the docker CLI is run as before", async () => {
        served.answers.set("/containers/json", { status: 500, body: "{}" });
        expect((await stacks()).map(({ name }) => name)).toEqual(["by-cli"]);
        process.env["DOCKER_HOST"] = "tcp://127.0.0.1:1";
        expect((await stacks()).map(({ name }) => name)).toEqual(["by-cli"]);
        // held for the polls as the engine's own answer is
        await stacks();
        expect(cli().toSorted()).toEqual(["compose ls", "compose ls", "ps -a", "ps -a"]);
    });

    test("the disks and memory are read once for the polls of ten seconds, the engine saying where its data is", async () => {
        const read = async () => HostStatsSchema.parse(JSON.parse(await hostStats(shell)));
        const [first, second] = await Promise.all([read(), read()]);
        expect(second).toEqual(first);
        expect(await read()).toEqual(first);
        expect(first.disks[0]).toMatchObject({ role: "docker", path: tmpdir() });
        expect([asked("/info"), cli()]).toEqual([1, []]);
        process.env["DOCKER_HOST"] = "tcp://127.0.0.1:1";
        expect((await read()).disks.map(({ role }) => role)).toEqual(["stacks"]);
        expect(cli()).toEqual(["info --format"]);
    });
});
