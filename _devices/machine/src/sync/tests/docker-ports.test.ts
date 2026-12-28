import { DOCKER_ANSWER_MS, INSPECT_FORMAT, parsePublishedPorts, publishedPortsReader, readPublishedPorts, type RunDocker } from "../docker-ports.js";
import type { ExecResult } from "../exec.js";

// WHAT THIS MACHINE'S DOCKER PUBLISHES, read the way the port mirror reads it: the ports a container holds now, and the
// ones a container Docker starts again by itself will hold once it is back.

type Bindings = Readonly<Record<string, readonly { readonly HostIp: string; readonly HostPort: string }[]>> | null;

// One container as `docker inspect --format INSPECT_FORMAT` printed it on Docker Desktop (Docker 28): a leading "/" on
// the name, the running flag, the restart policy, the bindings as JSON.
const container = (name: string, running: boolean, policy: string, bindings: Bindings): string =>
    `/${name}|${String(running)}|${policy}|${JSON.stringify(bindings)}`;

const on = (port: string, hostIp = ""): Bindings => ({ "5432/tcp": [{ HostIp: hostIp, HostPort: port }] });

describe("parsePublishedPorts", () => {
    // Docker starts `always` and `unless-stopped` containers again by itself, its own restart included: that window is where a
    // bind probe finds their ports free. A forward listens on 127.0.0.1, so what leaves that address free does not count.
    it.each<[string, string, number[]]>([
        ["a running container, whatever its policy", container("c", true, "no", { ...on("6333"), "6334/tcp": [{ HostIp: "", HostPort: "6334" }] }), [6333, 6334]],
        ["a stopped one Docker brings back", container("c", false, "unless-stopped", on("5440")), [5440]],
        ["a stopped one that always restarts", container("c", false, "always", on("6379")), [6379]],
        ["a stopped one that stays down", container("c", false, "no", on("5432")), []],
        ["one that restarts on failure only", container("c", false, "on-failure", on("8080")), []],
        ["UDP alone on the requested number", container("c", true, "no", { "5678/udp": [{ HostIp: "", HostPort: "5678" }] }), []],
        ["a binding on loopback", container("c", true, "no", on("5001", "127.0.0.1")), [5001]],
        ["a binding on IPv6 loopback", container("c", true, "no", on("5002", "::1")), []],
        ["a binding on every interface", container("c", true, "no", on("5003", "0.0.0.0")), [5003]],
        ["a binding on another address", container("c", true, "no", on("5004", "192.168.1.20")), []],
        // Docker picks one port of a range when the container starts, so until then each of them is spoken for.
        ["a range", container("c", false, "always", on("8000-8002")), [8000, 8001, 8002]],
    ])("reads the ports of %s", (_what, printed, ports) => {
        expect(parsePublishedPorts(printed)).toEqual(new Map(ports.map((port) => [port, "c"])));
    });

    it("skips a line it cannot read, and keeps every other", () => {
        const printed = ["WARNING: the engine is slow", "/broken|true|always|{not json", "/short|true", "", container("db", true, "no", on("5440")), ""].join("\r\n");
        expect(parsePublishedPorts(printed)).toEqual(new Map([[5440, "db"]]));
    });
});

// A docker that answers each call in turn, recording what it was asked.
const answering = (...answers: ExecResult[]) => {
    const asked: (readonly string[])[] = [];
    const docker: RunDocker = async (args) => {
        asked.push(args);
        const answer = answers.shift();
        if (answer === undefined) {
            throw new Error(`docker ${args.join(" ")} was asked once more than this test expects`);
        }
        return await Promise.resolve(answer);
    };
    return { docker, asked };
};

const ok = (stdout: string): ExecResult => ({ status: 0, stdout, stderr: "" });

describe("readPublishedPorts", () => {
    it("lists every container, then inspects them all in one call", async () => {
        const { docker, asked } = answering(ok("3f2f3116c2c7\na87c91dcfb9d\n"), ok(`${container("intentic-postgres-1", true, "unless-stopped", on("5440"))}\n`));
        expect(await readPublishedPorts(docker)).toEqual(new Map([[5440, "intentic-postgres-1"]]));
        expect(asked).toEqual([
            ["ps", "--all", "--quiet"],
            ["inspect", "--format", INSPECT_FORMAT, "3f2f3116c2c7", "a87c91dcfb9d"],
        ]);
    });

    // "Unknown", never "nothing": an empty answer here would leave the mirror trusting the bind probe alone.
    it("answers unknown when docker is missing or past its bound, the engine is down or refuses, or the inspection fails", async () => {
        // Missing from PATH, and killed at its bound: no exit status at all.
        expect(await readPublishedPorts(answering({ status: null, stdout: "", stderr: "spawn docker ENOENT" }).docker)).toBeUndefined();
        expect(await readPublishedPorts(answering({ status: 1, stdout: "", stderr: "Cannot connect to the Docker daemon" }).docker)).toBeUndefined();
        expect(await readPublishedPorts(answering({ status: 1, stdout: "", stderr: "permission denied while trying to connect" }).docker)).toBeUndefined();
        // A container removed between the two calls: the inspection exits non-zero.
        const vanished = answering(ok("3f2f3116c2c7\n"), { status: 1, stdout: "", stderr: "Error: No such object: 3f2f3116c2c7" });
        expect(await readPublishedPorts(vanished.docker)).toBeUndefined();
    });
});

describe("publishedPortsReader", () => {
    const T0 = 1_700_000_000_000;
    const published = new Map([[5440, "intentic-postgres-1"]]);

    it("asks Docker at most once per answer's lifetime, an unanswered ask included", async () => {
        let clock = T0;
        // The engine is still starting at the first ask, and answers by the second.
        const answers = [undefined, published];
        let asks = 0;
        const read = publishedPortsReader(
            () => {},
            async () => {
                asks += 1;
                return await Promise.resolve(answers[asks - 1]);
            },
            () => clock,
        );
        expect(await read()).toBeUndefined();
        clock = T0 + DOCKER_ANSWER_MS - 1;
        expect(await read()).toBeUndefined();
        expect(asks).toBe(1);
        clock = T0 + DOCKER_ANSWER_MS;
        expect(await read()).toEqual(published);
        expect(asks).toBe(2);
    });

    // A throw out of a pairing's pass reads as its sandbox being unreachable, so a failed ask is an unknown answer.
    it("never throws: a failed ask is an unknown answer, and the log says what failed", async () => {
        const said: string[] = [];
        const read = publishedPortsReader(
            (line) => void said.push(line),
            async () => await Promise.reject(new Error("docker went away mid-call")),
            () => T0,
        );
        expect(await read()).toBeUndefined();
        expect(said).toEqual(["  asking Docker which ports it publishes failed: docker went away mid-call"]);
    });
});
