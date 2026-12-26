import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PERSON_RESERVE_BYTES, type RoomAnswer } from "../memory-room.mjs";
import { belowFloor, biggestProcesses, holdShort, notStartedWords, shortDecision, START_FLOOR_BYTES } from "./memory-floor.mjs";

// (2026-11-19) "[memory-room] … still short of memory after 120s (0.1 GiB free) — starting anyway" was followed by the
// memory guard's SIGKILL; it killed 12 processes in 8 of 14 build sessions read closely. (2026-12-08) Above the floor it
// started short into a certain kill: `cargo test -p integra-render` with 8.3 GiB free, whose test binary took 12.6 before.

const GIB = 1024 ** 3;
const short = (freeGib: number | undefined, over: Partial<RoomAnswer> = {}): RoomAnswer => ({
    verdict: "refuse",
    waitedMs: 120_000,
    needBytes: 8 * GIB,
    freeBytes: freeGib === undefined ? undefined : freeGib * GIB,
    reservedBytes: 0,
    source: "daemon",
    diagnosis: "Sandbox memory is low",
    ...over,
});
const room: RoomAnswer = { ...short(9), verdict: "run" };
const priced = { bytes: 14.5 * GIB, peakBytes: 12.6 * GIB, runs: 3, command: "cargo test --lib -p integra-render" };
// The same command's answer: what it asks for is its price and the person's turn kept beside it.
const measured = (freeGib: number | undefined, over: Partial<RoomAnswer> = {}): RoomAnswer => short(freeGib, { needBytes: 15.5 * GIB, priced, ...over });

test("only a held command with less than a person's turn free is below the floor; an unmeasured sandbox never is", () => {
    expect(START_FLOOR_BYTES).toBe(PERSON_RESERVE_BYTES);
    expect([short(0.1), short(1), short(undefined), { ...room, freeBytes: 0 }].map(belowFloor)).toEqual([true, false, false, false]);
});

test.each<[what: string, answer: RoomAnswer, soon: string, atCeiling: string]>([
    ["admitted", room, "start", "start"],
    ["below the floor", short(0.5, { stuck: true }), "hold", "stop"],
    ["short, admitted work still running", short(3, { stuck: false }), "hold", "start"],
    ["short, waiting no help, and its price does not fit", short(6.9, { stuck: true }), "hold", "start"],
    ["short of the person's turn alone, waiting no help", short(7, { stuck: true }), "start", "start"],
    ["the same with no daemon to say whether waiting helps", short(7), "start", "start"],
    ["the same with admitted work still running", short(7, { stuck: false }), "hold", "start"],
    // (2026-12-26 19:44) Ten commands were started into a sandbox that spent 37% of its time waiting on memory.
    ["everything here waiting on memory, whatever is free", short(20, { stuck: true, stalled: true }), "hold", "stop"],
    ["measured past what is free", measured(8.3, { stuck: true }), "hold", "stop"],
    ["measured, its peak free but not its margin", measured(12.6, { stuck: true }), "hold", "start"],
    ["an unmeasured sandbox", measured(undefined), "start", "start"],
])("short of room, with time left and at the ceiling: %s", (_what, answer, soon, atCeiling) => {
    expect([shortDecision(answer, { last: false }), shortDecision(answer, { last: true })]).toEqual([soon, atCeiling]);
});

describe("holding a command short of room", () => {
    // A clock the asks move: each takes the seconds it was given, after a first wait of two minutes.
    const hold = async (first: RoomAnswer, ceilingSeconds: number, answers: RoomAnswer[], instant = false) => {
        let clock = 120_000;
        const said: string[] = [];
        const asked: [seconds: number, last: boolean][] = [];
        const ended = await holdShort({
            answer: first,
            ceilingSeconds,
            label: "cargo",
            say: (line) => said.push(line),
            startedAt: 0,
            now: () => clock,
            biggest: () => [{ pid: 42, name: "rustc", bytes: 3.2 * GIB, owner: "c-abc" }],
            sleep: async (ms) => void (clock += ms),
            ask: async (seconds, last) => {
                asked.push([seconds, last]);
                clock += instant ? 0 : seconds * 1000;
                return answers.shift() ?? first;
            },
        });
        return { ended, said, asked };
    };

    test("it keeps asking, saying what holds the memory, and starts once there is room", async () => {
        const { ended, said, asked } = await hold(short(0.1, { waitedFor: "first" }), 900, [short(0.2), room]);
        expect(ended).toMatchObject({ verdict: "run", waitedMs: 240_000, waitedFor: "first" });
        expect(ended.notStarted).toBeUndefined();
        expect(asked).toEqual([[60, false], [60, false]]);
        expect(said).toHaveLength(2);
        expect(said[0]).toContain("rustc (pid 42, 3.2 GiB, conversation c-abc)");
    });

    test("held to its ceiling, it is not started below the floor or past its measured peak, and starts with what there is otherwise", async () => {
        const below = await hold(short(0.1), 270, []);
        expect(below.ended).toMatchObject({ notStarted: true, waitedMs: 270_000 });
        // The last ask says none follows, so the daemon decides rather than holds.
        expect(below.asked).toEqual([[60, false], [60, false], [30, true]]);
        expect((await hold(measured(8.3, { stuck: false }), 300, [])).ended.notStarted).toBe(true);
        expect((await hold(short(3, { stuck: false }), 300, [])).ended.notStarted).toBeUndefined();
    });

    test("the daemon's own decision stands", async () => {
        const { ended, asked } = await hold(short(3, { stuck: true, decision: "hold" }), 900, [short(0.1, { decision: "start" })]);
        expect(ended.notStarted).toBeUndefined();
        expect(asked).toHaveLength(1);
    });

    test("an ask that answers at once is not asked again in a loop", async () => {
        // 12 s of ceiling left, a 5 s pause after each instant answer: three asks, not thousands.
        expect((await hold(short(0.1), 132, [], true)).asked).toHaveLength(3);
    });
});

test("a command stopped for its measured peak is told how to make it fit, one below the floor or in a stall only to try again", () => {
    expect(notStartedWords("cargo", measured(8.3), 120_000)).toContain("`-j 2`");
    expect(notStartedWords("cargo", measured(0.1), 120_000)).toContain("0.1 GiB free");
    expect(notStartedWords("cargo", short(20, { stalled: true }), 120_000)).toContain("still stalling on memory");
});

describe("on a machine", () => {
    let dir: string;
    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), "memory-floor-"));
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    test("the biggest processes are read off procfs, largest first, with the conversation each runs for", () => {
        const add = (pid: string, name: string, kib: number, environ = ""): void => {
            mkdirSync(join(dir, pid));
            writeFileSync(join(dir, pid, "status"), `Name:\t${name}\nVmRSS:\t${kib} kB\n`);
            writeFileSync(join(dir, pid, "environ"), `PATH=/bin\0${environ}`);
        };
        add("10", "node", 1024);
        add("11", "rustc", 4 * 1024 ** 2, "INTENTIC_TURN_OWNER=c-1\0");
        add("12", "cc1plus", 2 * 1024 ** 2);
        mkdirSync(join(dir, "self"));
        expect(biggestProcesses(2, dir)).toEqual([
            { pid: 11, name: "rustc", bytes: 4 * GIB, owner: "c-1" },
            { pid: 12, name: "cc1plus", bytes: 2 * GIB, owner: undefined },
        ]);
    });

    // The command queue-run runs before every heavy one: exit 75 is "not started", and stdout is what its admission holds,
    // which the command's launcher sizes its jobs to.
    test.each<[what: string, answer: RoomAnswer, code: number, admitted: number]>([
        ["room", { ...room, waitedMs: 0 }, 0, 7],
        ["short of the person's turn alone", short(7), 0, 0],
        ["started short by the daemon, into the room there is and not its whole price", short(3, { decision: "start", costBytes: 7 * GIB }), 0, 3],
        ["measured past what is free, and stopped by the daemon", measured(8.3, { decision: "stop" }), 75, 0],
    ])("memory-room: %s", async (_what, answer, code, admitted) => {
        const socket = join(dir, "room.sock");
        const server: Server = createServer((_request, response) => response.end(JSON.stringify(answer)));
        await new Promise<void>((resolve) => server.listen(socket, resolve));
        const cli = join(import.meta.dirname, "..", "memory-room.mjs");
        const child = spawn("node", [cli, "--size", "cargo-build", "--wait", "0", "--ceiling", "900", "--admitted"], { env: { ...process.env, INTENTIC_ROOM_SOCKET: socket } });
        let stdout = "";
        child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
        const exit = await new Promise((resolve) => child.on("close", resolve));
        server.close();
        expect({ exit, stdout }).toEqual({ exit: code, stdout: `${admitted * GIB}\n` });
    });
});
