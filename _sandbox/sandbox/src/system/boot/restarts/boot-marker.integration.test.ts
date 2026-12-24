import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Logger, pino } from "pino";
import { claimBootMarker as claim, markAsleep, previousRun, previousRunDied, resetStopNoted, writeRestartIntent } from "./boot-marker.js";
import { announceStop } from "./daemon-stop.js";
import { BOOT_AT, CONTAINER_ID, CULPRIT, jsonLines, KERNEL_ZERO, kmsgText, netdKills, NIGHT_SUMMARY, pressure, STARTED_AT } from "./memory-incident.testing.js";
import { type PostMortemSources, readPostMortem, resetPostMortem } from "./post-mortem.js";
import { RESTART_INTENT_FILE, type RestartRecord, RESTARTS_FILE } from "./restart-record.js";
import { kernelLinesOf } from "../../resources/kernel-oom-lines.js";
import { NETD_KILLS_FILE, PRESSURE_FILE } from "../../resources/memory-records.js";
import { processIdentity, type ProcessIdentity } from "../../resources/proc-stat.js";

const setup = async (): Promise<{ dir: string; lines: Record<string, unknown>[]; logger: Logger }> => {
    const dir = await mkdtemp(join(tmpdir(), "boot-marker-"));
    const lines: Record<string, unknown>[] = [];
    // SAFETY: pino writes one JSON object per line.
    const logger = pino({ level: "debug", messageKey: "message" }, { write: (line: string) => void lines.push(JSON.parse(line) as Record<string, unknown>) });
    return { dir, lines, logger };
};

// The kernel's log as a test sees it unless it says otherwise: empty, so no claim here reads this machine's own ring.
const QUIET_KERNEL: PostMortemSources = { kernelLog: () => ({ lines: [], source: "kmsg" }), containerId: () => undefined, kernelZero: () => 0 };

// Every claim keeps its /tmp marker inside its own directory, never the machine's.
const claimBootMarker = (dir: string, logger: Logger, now?: number, postMortem: PostMortemSources = QUIET_KERNEL): ReturnType<typeof claim> => {
    const tmpMarker = join(dir, "tmp-marker");
    return claim(dir, logger, now === undefined ? { tmpMarker, postMortem } : { tmpMarker, now, postMortem });
};

const restarts = async (dir: string): Promise<RestartRecord[]> =>
    (await readFile(join(dir, RESTARTS_FILE), "utf8"))
        .trim()
        .split("\n")
        // SAFETY: appendRestart writes one RestartRecord per line.
        .map((line) => JSON.parse(line) as RestartRecord);

const messageOf = (line: Record<string, unknown> | undefined): string => String(line?.["message"]);

afterEach(() => {
    resetStopNoted();
    resetPostMortem();
});

const self = (): ProcessIdentity => {
    const identity = processIdentity();
    if (identity === undefined) {
        throw new Error("procfs did not identify the test process");
    }
    return identity;
};

// A pid that is certainly gone: a process that has already exited. A made-up number is a corpse only until the
// container happens to be running that many processes: a hardcoded 4242 was alive in CI, and every death
// certificate here came back as a co-tenant notice instead.
const deadPid = (): number => spawnSync(process.execPath, ["-e", ""]).pid;

test("a first boot says so in one info line, claims the marker, and an exit outside the stop is not graceful", async () => {
    const { dir, lines, logger } = await setup();
    const marker = claimBootMarker(dir, logger);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ level: 30, previous: { ended: "unknown", graceful: false }, build: { version: expect.any(String) } });
    expect(messageOf(lines[0])).toMatch(/^daemon .* starting; previous run ended: unknown/u);
    const running: Record<string, unknown> = JSON.parse(await readFile(join(dir, "daemon-exit.json"), "utf8"));
    expect(running).toMatchObject({ state: "running", ...self(), version: expect.any(String) });
    const container = processIdentity(1);
    if (container !== undefined) {
        expect(running).toHaveProperty("containerStartTicks", container.startTimeTicks);
    }

    marker.markExited(0);
    expect(JSON.parse(await readFile(join(dir, "daemon-exit.json"), "utf8"))).toMatchObject({ state: "exited", exitCode: 0, graceful: false });
});

test("a stop is recorded with its signal and initiator, and the next boot files it and spends the intent", async () => {
    const { dir, lines, logger } = await setup();
    const start = Date.now();
    const marker = claimBootMarker(dir, logger, start);
    writeRestartIntent(dir, { by: "ic", host: "rog", side: "wsl", action: "update", reason: "a newer image" });
    announceStop(logger, dir, 0, { signal: "SIGTERM" });
    expect(lines.at(-1)).toMatchObject({ level: 30, signal: "SIGTERM", initiator: { by: "ic", action: "update" }, exitCode: 0 });
    expect(messageOf(lines.at(-1))).toContain("shutting down intentic sandbox daemon… (SIGTERM, ic on rog (wsl) asked to update: a newer image");
    marker.markExited(0);
    expect(JSON.parse(await readFile(join(dir, "daemon-exit.json"), "utf8"))).toMatchObject({ state: "exited", graceful: true, signal: "SIGTERM", stopReason: expect.stringContaining("asked to update") });

    lines.length = 0;
    claimBootMarker(dir, logger, start + 60_000);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ level: 30, previous: { ended: "stopped", graceful: true, signal: "SIGTERM", intent: { by: "ic", action: "update" } } });
    expect(messageOf(lines[0])).toContain("previous run ended: stopped gracefully on SIGTERM");
    expect(previousRun()).toMatchObject({ ended: "stopped", tmpCleared: false });
    const filed = await restarts(dir);
    expect(filed).toHaveLength(2);
    expect(filed[1]).toMatchObject({ boot: { pid: process.pid }, previous: { ended: "stopped", intent: { reason: "a newer image" } } });
    expect(existsSync(join(dir, RESTART_INTENT_FILE))).toBe(false);
});

test("a daemon that stops for a reason of its own writes it as the restart intent", async () => {
    const { dir, lines, logger } = await setup();
    claimBootMarker(dir, logger);
    announceStop(logger, dir, 75, undefined);
    expect(lines.at(-1)).toMatchObject({ initiator: { by: "daemon", action: "restart", reason: expect.stringContaining("control link") }, exitCode: 75 });
    expect(JSON.parse(await readFile(join(dir, RESTART_INTENT_FILE), "utf8"))).toMatchObject({ by: "daemon", action: "restart" });
});

test("a SIGTERM with no intent says nobody recorded who sent it", async () => {
    const { dir, lines, logger } = await setup();
    claimBootMarker(dir, logger);
    announceStop(logger, dir, 0, { signal: "SIGTERM" });
    expect(lines.at(-1)).not.toHaveProperty("initiator");
    expect(messageOf(lines.at(-1))).toContain("(SIGTERM, no initiator recorded;");
});

test("an emptied /tmp is noticed at the next boot", async () => {
    const { dir, lines, logger } = await setup();
    claimBootMarker(dir, logger).markExited(0);
    rmSync(join(dir, "tmp-marker"));
    lines.length = 0;
    claimBootMarker(dir, logger);
    expect(lines[0]).toMatchObject({ previous: { tmpCleared: true, containerRestarted: false } });
    expect(messageOf(lines[0])).toContain("/tmp was emptied");
});

test("a marker still saying running is reported as an unannounced death", async () => {
    const { dir, lines, logger } = await setup();
    const died = deadPid();
    await writeFile(join(dir, "daemon-exit.json"), JSON.stringify({ state: "running", pid: died, startTimeTicks: 1, startedAt: 1_000 }));
    claimBootMarker(dir, logger);
    // What checks the conversation database before anything reads it (store/conversations-db-recovery.ts).
    expect(previousRunDied()).toBe(true);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ level: 50, diedPid: died, previous: { ended: "killed", graceful: false } });
    expect(messageOf(lines[0])).toContain("previous run ended: was killed without warning");
    expect(lines[0]).not.toHaveProperty("fatalReports");
    expect(lines[0]).not.toHaveProperty("ownerPid");
});

// A report as --report-on-fatalerror writes it, cut to the fields the boot reads.
const fatalReport = (pid: number, at: number): string =>
    JSON.stringify({
        header: { processId: pid, dumpEventTimeStamp: String(at), trigger: "OOMError", event: "Allocation failed - JavaScript heap out of memory" },
        javascriptHeap: { totalMemory: 3_234_471_936 },
    });

test("a fatal-error report left by the dead pid is named in the death certificate, with what it says ended it", async () => {
    const { dir, lines, logger } = await setup();
    const died = deadPid();
    const other = died + 1;
    // Node's own name for it: report.<date>.<time>.<pid>.<thread>.<sequence>.json.
    const report = `report.20261123.225125.${died}.0.001.json`;
    await writeFile(join(dir, "daemon-exit.json"), JSON.stringify({ state: "running", pid: died, startTimeTicks: 1, startedAt: 1_000 }));
    await writeFile(join(dir, report), fatalReport(died, 5_000));
    // Another pid's report must not be attributed to this death.
    await writeFile(join(dir, `report.20261123.225125.${other}.0.001.json`), fatalReport(other, 5_000));
    claimBootMarker(dir, logger);
    expect(lines[0]).toMatchObject({ level: 50, diedPid: died, fatalReports: [report], previous: { ended: "crashed" } });
    expect(messageOf(lines[0])).toContain("died on a fatal error: Allocation failed - JavaScript heap out of memory (its heap at 3.0 GB)");
    expect(JSON.stringify(lines[0])).not.toContain(`.${String(other)}.0.001.json`);
    // It never ran its exit hook: what checks for half-written state after a kill checks after this too.
    expect(previousRunDied()).toBe(true);
});

test("a report the same pid left in an earlier run is not this death's", async () => {
    const { dir, lines, logger } = await setup();
    const died = deadPid();
    await writeFile(join(dir, "daemon-exit.json"), JSON.stringify({ state: "running", pid: died, startTimeTicks: 1, startedAt: 10_000 }));
    // The daemon is the same low pid in every container it boots in; this one died before the run started.
    await writeFile(join(dir, `report.20261120.010101.${died}.0.001.json`), fatalReport(died, 9_000));
    claimBootMarker(dir, logger);
    expect(lines[0]).toMatchObject({ previous: { ended: "killed" } });
    expect(lines[0]).not.toHaveProperty("fatalReports");
});

// The report netd asks for with SIGUSR2 before it kills a stuck daemon: the stuck kill is not a fatal error, whole or cut
// short by the kill.
test("a report the dead pid wrote on netd's signal is no fatal error", async () => {
    const { dir, lines, logger } = await setup();
    const died = deadPid();
    await writeFile(join(dir, "daemon-exit.json"), JSON.stringify({ state: "running", pid: died, startTimeTicks: 1, startedAt: 1_000 }));
    await writeFile(
        join(dir, `report.20261124.010101.${died}.0.001.json`),
        JSON.stringify({ header: { processId: died, dumpEventTimeStamp: "5000", trigger: "Signal", event: "SIGUSR2" } }),
    );
    await writeFile(join(dir, `report.20261124.010102.${died}.0.002.json`), `{\n  "header": {\n    "event": "SIGUSR2",\n    "trigger": "Signal",\n    "file`);
    claimBootMarker(dir, logger);
    expect(lines[0]).toMatchObject({ previous: { ended: "killed" } });
    expect(lines[0]).not.toHaveProperty("fatalReports");
});

test("a boot keeps only the newest diagnostic reports", async () => {
    const { dir, logger } = await setup();
    const died = deadPid();
    await writeFile(join(dir, "daemon-exit.json"), JSON.stringify({ state: "running", pid: died, startTimeTicks: 1, startedAt: 1_000 }));
    const names = Array.from({ length: 12 }, (_, index) => `report.20261124.0101${String(index).padStart(2, "0")}.${died}.0.001.json`);
    await Promise.all(names.map((name) => writeFile(join(dir, name), fatalReport(died, 5_000))));
    claimBootMarker(dir, logger);
    // The newest was read first: the death is still named a crash, from the reports pruning keeps.
    expect((await restarts(dir)).at(-1)?.previous).toMatchObject({ ended: "crashed" });
    expect(names.map((name) => existsSync(join(dir, name)))).toEqual([false, false, ...Array.from({ length: 10 }, () => true)]);
});

test("a marker whose owner is still running is a co-tenant, not a corpse, and its record is left alone", async () => {
    const { dir, lines, logger } = await setup();
    const identity = self();
    const owner = JSON.stringify({ state: "running", ...identity, startedAt: 1_000 });
    await writeFile(join(dir, "daemon-exit.json"), owner);
    const marker = claimBootMarker(dir, logger);
    expect(lines[0]).toMatchObject({ level: 40, ownerPid: identity.pid, logsDir: dir });
    expect(lines[0]).not.toHaveProperty("diedPid");
    expect(await readFile(join(dir, "daemon-exit.json"), "utf8")).toBe(owner);

    // And its exit hook stays a no-op: this run's end says nothing about the run that owns the marker.
    marker.markExited(0);
    expect(await readFile(join(dir, "daemon-exit.json"), "utf8")).toBe(owner);
});

test("a clean previous exit from before `graceful` reads as a stop, in one info line", async () => {
    const { dir, lines, logger } = await setup();
    await writeFile(
        join(dir, "daemon-exit.json"),
        JSON.stringify({ state: "exited", pid: 4242, startTimeTicks: 1, startedAt: 1_000, endedAt: 2_000, exitCode: 0 }),
    );
    claimBootMarker(dir, logger);
    expect(previousRunDied()).toBe(false);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ level: 30, previous: { ended: "stopped", graceful: true, uptimeSeconds: 1 } });
    expect(lines[0]).not.toHaveProperty("diedPid");
});

test("a death an initiator announced first is a warning naming it, not an unexplained kill", async () => {
    const { dir, lines, logger } = await setup();
    const startedAt = Date.now() - 60_000;
    await writeFile(join(dir, "daemon-exit.json"), JSON.stringify({ state: "running", pid: deadPid(), startTimeTicks: 1, startedAt }));
    writeRestartIntent(dir, { by: "keeper", action: "recreate", reason: "health failed", checks: ["health"] });
    claimBootMarker(dir, logger);
    expect(lines[0]).toMatchObject({ level: 40, previous: { ended: "killed", intent: { by: "keeper", checks: ["health"] } } });
    expect(messageOf(lines[0])).toContain("keeper asked to recreate: health failed [failed checks: health]");
});

test("a running marker whose pid was recycled is a death certificate, not a live co-tenant", async () => {
    const { dir, lines, logger } = await setup();
    const identity = self();
    await writeFile(
        join(dir, "daemon-exit.json"),
        JSON.stringify({ state: "running", ...identity, startTimeTicks: identity.startTimeTicks - 1, startedAt: 1_000 }),
    );

    claimBootMarker(dir, logger);

    expect(lines[0]).toMatchObject({ level: 50, diedPid: identity.pid });
    expect(lines[0]).not.toHaveProperty("ownerPid");
});

// 2026-11-05: the boot after the runaway filed "killed without warning". The records it now has name the cause.
test("a run netd killed while memory ran out is filed under its named cause, with its post-mortem, and handed to the resume pass", async () => {
    const root = await mkdtemp(join(tmpdir(), "boot-marker-"));
    const dir = join(root, "logs");
    await mkdir(dir);
    const { lines, logger } = await setup();
    const died = deadPid();
    await writeFile(join(dir, "daemon-exit.json"), JSON.stringify({ state: "running", pid: died, startTimeTicks: 1, startedAt: STARTED_AT }));
    await writeFile(join(dir, NETD_KILLS_FILE), jsonLines(netdKills().map((kill) => (kill.kind === "stuck" ? { ...kill, pid: died } : kill))));
    await writeFile(join(dir, PRESSURE_FILE), jsonLines(pressure()));
    const night: PostMortemSources = { kernelLog: () => ({ lines: kernelLinesOf(kmsgText()), source: "kmsg" }), containerId: () => CONTAINER_ID, kernelZero: () => KERNEL_ZERO };
    claimBootMarker(dir, logger, BOOT_AT, night);

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ level: 50, diedPid: died, previous: { ended: "netd-stuck", postMortem: { cause: "memory", culprits: [CULPRIT] } } });
    expect(messageOf(lines[0])).toContain(`previous run ended: was killed: ${NIGHT_SUMMARY}`);
    const [filed] = await restarts(dir);
    expect(filed?.previous).toMatchObject({ ended: "netd-stuck", graceful: false, postMortem: { cause: "memory", summary: NIGHT_SUMMARY } });
    // The record keeps the stuck kill and the newest of the restarts netd killed; the resume pass gets every one.
    expect(filed?.previous.postMortem?.netd).toHaveLength(11);
    expect((await readPostMortem(root))?.netd).toHaveLength(35);
});

test("a killed run with nothing on file keeps the guess, and says what was looked at", async () => {
    const { dir, lines, logger } = await setup();
    await writeFile(join(dir, "daemon-exit.json"), JSON.stringify({ state: "running", pid: deadPid(), startTimeTicks: 1, startedAt: Date.now() - 60_000 }));
    claimBootMarker(dir, logger);
    expect(lines[0]).toMatchObject({ previous: { ended: "killed", postMortem: { cause: "unknown", culprits: [] } } });
    expect(messageOf(lines[0])).toContain("was killed without warning (SIGKILL, a kernel OOM kill, a forced container stop, netd killing a stuck daemon, or the host going down); nothing on file names the hand");
});

// (2026-12-24) A machine suspended with its memory (system/sleep/suspend.ts) never exits, and boots cold when the provider
// dropped the snapshot: that boot must read the sleep, not a kill nobody announced.
test("a run suspended and never resumed reads as a stop, and one that resumed is running again", async () => {
    const { dir, lines, logger } = await setup();
    claimBootMarker(dir, logger);
    const markAwake = markAsleep("suspended while idle");
    expect(JSON.parse(await readFile(join(dir, "daemon-exit.json"), "utf8"))).toMatchObject({ state: "exited", graceful: true, exitCode: 0 });
    claimBootMarker(dir, logger);
    expect(lines.at(-1)).toMatchObject({ level: 30, previous: { ended: "stopped", graceful: true, reason: "suspended while idle" } });
    expect(previousRunDied()).toBe(false);

    markAwake();
    expect(JSON.parse(await readFile(join(dir, "daemon-exit.json"), "utf8"))).toMatchObject({ state: "running", ...self() });
});
