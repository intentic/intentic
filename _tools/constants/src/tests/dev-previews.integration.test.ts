import { spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    endedNote,
    freePreviewPort,
    hostLabel,
    idleRecords,
    noteStop,
    openPreviewLog,
    overCap,
    ownerOf,
    parseRecord,
    pidNamespaceOf,
    preferredPort,
    PREVIEW_ASLEEP_MS,
    PREVIEW_PORTS,
    type PreviewRecord,
    readRecords,
    recordPath,
    sleepPreview,
    startTicksOf,
    stopPreview,
    touchRecord,
    writeRecord,
    // @ts-expect-error -- hand-written .mjs with a .d.mts beside it; see mirror-roots.mjs for why it isn't compiled.
} from "../dev-previews.mjs";

const NAMESPACE = "pid:[4026531836]";
const record = (overrides: Partial<PreviewRecord> = {}): PreviewRecord => ({
    v: 1,
    conversation: "brave-maple-ilnz",
    label: "demo",
    pid: 4242,
    startTicks: "900",
    pidNamespace: NAMESPACE,
    port: 47160,
    url: "http://brave-maple-ilnz.demo.localhost:47160/demo/",
    root: "/w/_site/demo",
    log: "/tmp/intentic-previews/brave-maple-ilnz--demo.log",
    startedAt: 1_000,
    lastActiveAt: 1_000,
    ...overrides,
});

let dir: string;
let proc: string;
beforeEach(() => {
    const home = mkdtempSync(join(tmpdir(), "previews-"));
    dir = join(home, "records");
    proc = join(home, "proc");
    mkdirSync(dir);
    mkdirSync(join(proc, "self", "ns"), { recursive: true });
    symlinkSync(NAMESPACE, join(proc, "self", "ns", "pid"));
});
afterEach(() => {
    rmSync(join(dir, ".."), { recursive: true, force: true });
});

// One process as procfs shows it: field 22 of its stat is its start tick, its environ carries the owner stamp.
const fakeProcess = (pid: number, ticks: string, owner: string): void => {
    mkdirSync(join(proc, String(pid)));
    writeFileSync(join(proc, String(pid), "stat"), `${String(pid)} (node (vite)) S ${"0 ".repeat(18)}${ticks} 0\n`);
    writeFileSync(join(proc, String(pid), "environ"), `PATH=/bin\0INTENTIC_TURN_OWNER=${owner}\0`);
};

test("a record is read back as written, an older one counting its start as its last use, and one that means nothing is refused", () => {
    expect(parseRecord(JSON.stringify(record()))).toEqual(record());
    expect(parseRecord(JSON.stringify(record({ url: "http://127.0.0.1:47160/demo/" })))?.url).toBe("http://127.0.0.1:47160/demo/");
    const { lastActiveAt: _dropped, ...older } = record({ startedAt: 5_000 });
    expect(parseRecord(JSON.stringify(older))?.lastActiveAt).toBe(5_000);
    for (const wrong of [{ url: "http://example.com:47160/demo/" }, { pid: 1 }, { port: 70_000 }, { startTicks: "x" }, { conversation: "" }]) {
        expect(parseRecord(JSON.stringify(record(wrong)))).toBeUndefined();
    }
    expect(parseRecord("{half")).toBeUndefined();
});

test.each([
    ["brave-maple-ilnz", "brave-maple-ilnz"],
    ["---Sub__Spry:falcon---", "sub-spry-falcon"],
    ["___", "preview"],
    [`${"a".repeat(62)}-tail`, "a".repeat(62)],
])("%s is the hostname label %s", (conversation, label) => {
    expect(hostLabel(conversation)).toBe(label);
});

// The records live in /tmp, where another user can plant a link: neither write may follow one.
test("writing a record or opening a log replaces a planted link and leaves its target alone", () => {
    const victim = join(dir, "victim");
    writeFileSync(victim, "keep me");
    const path = recordPath(dir, "brave-maple-ilnz", "demo");
    const log = join(dir, "brave-maple-ilnz--demo.log");
    symlinkSync(victim, path);
    symlinkSync(victim, log);
    writeRecord(dir, record());
    const opened = openPreviewLog(dir, "brave-maple-ilnz", "demo");
    writeFileSync(opened.fd, "server output");
    closeSync(opened.fd);
    expect(readFileSync(victim, "utf8")).toBe("keep me");
    expect(parseRecord(readFileSync(path, "utf8"))).toEqual(record());
    expect(readFileSync(log, "utf8")).toBe("server output");
    expect(readdirSync(dir).toSorted()).toEqual(["brave-maple-ilnz--demo.json", "brave-maple-ilnz--demo.log", "victim"]);
});

test("reading keeps a live record, retires a dead one with its stop reason, and leaves another namespace's alone", () => {
    fakeProcess(4242, "900", "brave-maple-ilnz");
    // A reused pid: a later start tick; and a process carrying another conversation's stamp.
    fakeProcess(5151, "1200", "quick-condor-0a8q");
    fakeProcess(6161, "300", "someone-else");
    const reused = record({ conversation: "quick-condor-0a8q", pid: 5151, startTicks: "300" });
    writeRecord(dir, record());
    writeRecord(dir, reused);
    writeRecord(dir, record({ conversation: "stolen", pid: 6161, startTicks: "300" }));
    writeRecord(dir, record({ conversation: "domain-turn-x1", pidNamespace: "pid:[4026532999]", pid: 7 }));
    writeFileSync(join(dir, "stray.json"), "not json");
    noteStop(dir, reused, "idle");

    expect(readRecords(dir, proc)).toEqual([record()]);
    expect(endedNote(dir, "quick-condor-0a8q", "demo")?.reason).toBe("idle");
    expect(endedNote(dir, "stolen", "demo")).toBeUndefined();
    expect(readdirSync(dir).toSorted()).toEqual(["brave-maple-ilnz--demo.json", "domain-turn-x1--demo.json", "quick-condor-0a8q--demo.ended"]);
});

test("a touch only ever moves the last use later, and never brings a stopped preview's record back", () => {
    const path = writeRecord(dir, record({ lastActiveAt: 5_000 }));
    expect(touchRecord(path, 9_000)?.lastActiveAt).toBe(9_000);
    expect(touchRecord(path, 7_000)?.lastActiveAt).toBe(9_000);
    expect(touchRecord(join(dir, "gone.json"), 9_000)).toBeUndefined();
});

test("one start over the cap stops the least recently used, and idle is measured from the last use", () => {
    const three = [record({ conversation: "a", lastActiveAt: 30 }), record({ conversation: "b", lastActiveAt: 10 }), record({ conversation: "c", lastActiveAt: 20 })];
    const names = (records: PreviewRecord[]) => records.map((one) => one.conversation);
    expect(names(overCap(three, 3))).toEqual(["b"]);
    expect(names(overCap(three, 2))).toEqual(["b", "c"]);
    expect(overCap(three.slice(0, 2), 3)).toEqual([]);
    expect(names(idleRecords(three, 10 + 600_000, 600_000))).toEqual(["b"]);
});

test("one asleep takes no place under the cap, and its idle bound is the longer one", () => {
    const asleep = record({ conversation: "z", lastActiveAt: 1, asleep: true });
    const three = [asleep, record({ conversation: "a", lastActiveAt: 30 }), record({ conversation: "b", lastActiveAt: 10 })];
    expect(overCap(three, 3)).toEqual([]);
    expect(overCap(three, 2).map((one) => one.conversation)).toEqual(["b"]);
    expect(idleRecords([asleep], 1 + 600_000, 600_000)).toEqual([]);
    expect(idleRecords([asleep], 1 + 600_000 + PREVIEW_ASLEEP_MS, 600_000)).toEqual([asleep]);
});

// A server that sleeps as vite.config.ts's does: on the signal it writes itself down as asleep, under the same pid.
const SLEEPER = `
    const { readFileSync, writeFileSync } = require("node:fs");
    process.on("SIGUSR2", () => {
        const path = process.env.RECORD;
        writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), asleep: true }));
    });
    process.on("SIGTERM", () => process.exit(0));
    console.log("up");
    setInterval(() => undefined, 1_000);
`;

// Printed once it runs, so its /proc environ is already its own and not the one forked from this process.
const running = async (command: string, args: readonly string[]) => {
    const env = { ...process.env, INTENTIC_TURN_OWNER: "brave-maple-ilnz", RECORD: recordPath(dir, "brave-maple-ilnz", "demo") };
    const child = spawn(command, args, { detached: true, stdio: ["ignore", "pipe", "ignore"], env });
    const exited = once(child, "exit");
    await once(child.stdout, "data");
    const pid = child.pid ?? 0;
    const live = record({ pid, startTicks: startTicksOf(pid) ?? "", pidNamespace: pidNamespaceOf() });
    writeRecord(dir, live);
    return { live, exited };
};

test("one put to sleep keeps its process and its address, with nothing to tell of an ending; put to sleep again, it is stopped", async () => {
    const { live, exited } = await running(process.execPath, ["-e", SLEEPER]);
    await sleepPreview(dir, live, "over the cap");
    expect(readRecords(dir)).toEqual([{ ...live, asleep: true }]);
    expect(endedNote(dir, "brave-maple-ilnz", "demo")).toBeUndefined();

    await sleepPreview(dir, { ...live, asleep: true }, "slept its time out");
    expect(await exited).toEqual([0, null]);
    expect(readRecords(dir)).toEqual([]);
    expect(endedNote(dir, "brave-maple-ilnz", "demo")?.reason).toBe("slept its time out");
});

test("one that knows no sleep ends, and its reason stays", async () => {
    const { live, exited } = await running("sh", ["-c", "echo up; exec sleep 60"]);
    await sleepPreview(dir, live, "over the cap");
    expect(await exited).toEqual([null, "SIGUSR2"]);
    expect(readRecords(dir)).toEqual([]);
    expect(endedNote(dir, "brave-maple-ilnz", "demo")?.reason).toBe("over the cap");
});

test("a conversation asks for one port in the range, and a taken or busy one is passed over, wrapping at the end", async () => {
    const { first, last } = PREVIEW_PORTS;
    const port = preferredPort("brave-maple-ilnz");
    expect(port >= first && port <= last).toBe(true);
    expect(await freePreviewPort(new Set([last - 1]), last - 1, async (one) => one !== last)).toBe(first);
    expect(await freePreviewPort(new Set(), first, async () => false)).toBeUndefined();
});

test("stopping one signals its process group and leaves the reason", async () => {
    const { live, exited } = await running("sh", ["-c", "echo up; exec sleep 60"]);
    expect(ownerOf(live.pid)).toBe("brave-maple-ilnz");
    expect(readRecords(dir)).toEqual([live]);
    await stopPreview(dir, live, "over the cap");
    expect(await exited).toEqual([null, "SIGTERM"]);
    expect(readdirSync(dir)).toEqual(["brave-maple-ilnz--demo.ended"]);
    expect(endedNote(dir, "brave-maple-ilnz", "demo")?.reason).toBe("over the cap");
});
