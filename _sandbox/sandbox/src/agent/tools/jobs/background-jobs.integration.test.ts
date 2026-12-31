import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { pino } from "pino";
import { memoryWatchJournal } from "../../../store/journals/watch-journal.js";
import { armWatcher, startWatcherRuntime, type WatcherRuntime } from "../../verification/watchers.js";
import { adoptBackgroundJobs, completionCheck, jobNote } from "./background-adoption.js";
import {
    type BackgroundJob,
    backgroundJobOf,
    backgroundJobSessions,
    ENDINGS_KEPT,
    jobHandle,
    jobLabel,
    JOB_MAX_MS,
    jobStatusPath,
    jobWritten,
    keptJobDirs,
    noteJobNotice,
    noteJobShell,
    noteModelRequest,
    leftJobs,
    restoreBackgroundJobs,
    settledBackgroundJobs,
    stopBackgroundJob,
    sweepJobEnds,
} from "./background-jobs.js";
import { openJobNow } from "./background-jobs.testing.js";
import { jobReport } from "./job-report.js";
import { fakeTurns } from "../../../seams/turn-starter.testing.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { wakeOf } from "../../../conversations/actor/conversation-state.js";
import { turnCloser } from "../../run/placement/turn-close.js";

// One fleet's actors, which hold every record the registry under test files.
const actors = memoryFleet().conversations;

// The fix for a job that used to die fifteen seconds after its turn: it is registered here while it runs, handed to a
// watch when the turn ends, and keeps its terminal off the reaper's list until it exits. Every conversation id in this
// file is its own, since the doors file into the one registry the whole file shares.

const logger = pino({ level: "silent" });

// This file's own tmp: a restart's sweep reads every job dir under the root it is given and ends the ones that never ran,
// so run over the machine's tmp it ended another file's job mid-test (CI 2026-10-29, ports.routes.integration.test.ts).
const ROOT = mkdtempSync(join(tmpdir(), "background-jobs-test-"));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const seedOf = (conversationId: string) => ({ conversationId, profile: {}, conversations: actors, tmp: ROOT });

// What the conversation's card lists, as its actor holds it.
const listed = (conversationId: string) => actors.state(conversationId)?.jobs;

const dirs: string[] = [];
afterEach(() => {
    for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

const opened = (conversationId: string, command = "pnpm build", toolUseId?: string, description?: string): BackgroundJob => {
    const job = openJobNow(seedOf(conversationId), {
        command,
        session: `agent-${conversationId}`,
        ...(toolUseId === undefined ? {} : { toolUseId }),
        ...(description === undefined ? {} : { description }),
    });
    if (job === undefined) {
        throw new Error("the job dir could not be minted");
    }
    dirs.push(job.dir);
    ranIn(job);
    return job;
};

// What bin/tmux-run writes before it opens the pane; a job without it never ran.
const ranIn = (job: BackgroundJob): void => writeFileSync(join(job.dir, "cmd"), `${job.command}\n`);

// A job dir as a dead daemon left it: on disk with its own `job.json`, and unknown to this process's registry. The
// prefix and the filename are the on-disk contract a restart reads back, so they are spelled here rather than
// imported.
const planted = (conversationId: string, file: Record<string, unknown> = {}): BackgroundJob => {
    const id = randomUUID();
    const dir = join(ROOT, `intentic-run-job-${id}`);
    mkdirSync(dir, { recursive: true });
    dirs.push(dir);
    const job: BackgroundJob = {
        id,
        conversationId,
        command: "pnpm build",
        label: "pnpm build",
        dir,
        session: `agent-${conversationId}`,
        startedAt: Date.now(),
        profile: {},
    };
    const { dir: _dir, profile, ...onDisk } = job;
    writeFileSync(join(dir, "job.json"), JSON.stringify({ ...onDisk, turn: profile, ...file }));
    ranIn(job);
    return job;
};

// What bin/tmux-run publishes when the command exits; existence alone is the completion signal.
const finish = (job: BackgroundJob, code = "0", output = "built\n"): void => {
    writeFileSync(`${job.dir}/out`, output);
    writeFileSync(jobStatusPath(job), `${code}\n`);
};

describe("background job registry", () => {
    it("holds a running job's terminal off the reaper and hands it out at settle exactly once", () => {
        const job = opened("conv-running");
        expect(backgroundJobSessions(actors)).toContain(job.session);
        expect(settledBackgroundJobs(actors, "conv-running").running.map((entry) => entry.id)).toEqual([job.id]);
        // Second settle on the same conversation (a steer, a wake) must not arm a second watch for one job.
        expect(settledBackgroundJobs(actors, "conv-running")).toEqual({ running: [], unseen: [] });
        // Still running, so the terminal is still spared.
        expect(backgroundJobSessions(actors)).toContain(job.session);
    });

    it("retires a job whose completion notice the model read, and reports nothing", () => {
        const job = opened("conv-read", "pnpm build", "tu-read");
        noteJobShell(actors, "tu-read", "bsh-read");
        finish(job);
        noteJobNotice(actors, "bsh-read");
        noteModelRequest(actors, "conv-read");
        expect(settledBackgroundJobs(actors, "conv-read")).toEqual({ running: [], unseen: [] });
        expect(backgroundJobSessions(actors)).not.toContain(job.session);
    });

    it("hands out a job that finished after the model's last request as unseen", () => {
        const queued = opened("conv-unseen", "pnpm test", "tu-unseen");
        noteJobShell(actors, "tu-unseen", "bsh-unseen");
        noteModelRequest(actors, "conv-unseen");
        finish(queued);
        noteJobNotice(actors, "bsh-unseen");
        const silent = opened("conv-unseen", "pnpm lint");
        finish(silent);
        expect(
            settledBackgroundJobs(actors, "conv-unseen")
                .unseen.map((entry) => entry.id)
                .toSorted(),
        ).toEqual([queued.id, silent.id].toSorted());
        expect(settledBackgroundJobs(actors, "conv-unseen")).toEqual({ running: [], unseen: [] });
    });

    // 2026-12-28: the terminal pass forgot a job the moment it saw its end, so a `wait` on a command that finished while
    // the agent worked on answered `unknown-target`, its end "already reported", when nothing had reported it.
    it("keeps a job that ended mid-turn to be asked about, its terminal freed and its card told, until the turn settles", async () => {
        const job = opened("conv-ended-early", "pnpm test", "tu-ended-early");
        noteJobShell(actors, "tu-ended-early", "bsh-ended-early");
        finish(job, "1", "2 failed\n");
        expect(backgroundJobSessions(actors)).not.toContain(job.session);
        expect(listed("conv-ended-early")).toMatchObject([{ id: job.id, exitCode: 1 }]);
        const asked = backgroundJobOf(actors, "conv-ended-early", "bsh-ended-early");
        expect(asked && (await jobReport(actors, asked))).toMatchObject({ exitCode: 1, outputTail: "2 failed\n" });
        // Answered, its end is told: the settle retires it and wakes nobody.
        expect(settledBackgroundJobs(actors, "conv-ended-early")).toEqual({ running: [], unseen: [] });
        expect(backgroundJobOf(actors, "conv-ended-early", "bsh-ended-early")).toBeUndefined();
    });

    it("hands out an end a terminal pass saw first only where a notice of it is still unread", () => {
        const queued = opened("conv-passed", "pnpm test", "tu-passed");
        noteJobShell(actors, "tu-passed", "bsh-passed");
        const silent = opened("conv-passed", "pnpm lint");
        finish(queued);
        finish(silent);
        noteJobNotice(actors, "bsh-passed");
        backgroundJobSessions(actors);
        expect(settledBackgroundJobs(actors, "conv-passed").unseen.map((entry) => entry.id)).toEqual([queued.id]);
    });

    it("lets go of an ended job no turn settles once it is past the ceiling, and at once where a watch holds it", () => {
        const unsettled = opened("conv-unsettled");
        finish(unsettled);
        backgroundJobSessions(actors, unsettled.startedAt + JOB_MAX_MS - 1);
        expect(backgroundJobOf(actors, "conv-unsettled", unsettled.id)).toBeDefined();
        backgroundJobSessions(actors, unsettled.startedAt + JOB_MAX_MS + 1);
        expect(backgroundJobOf(actors, "conv-unsettled", unsettled.id)).toBeUndefined();
        const awaited = opened("conv-awaited-end");
        settledBackgroundJobs(actors, "conv-awaited-end");
        finish(awaited);
        backgroundJobSessions(actors);
        expect(backgroundJobOf(actors, "conv-awaited-end", awaited.id)).toBeUndefined();
    });

    it("counts a notice as read only by a request of its own conversation", () => {
        const job = opened("conv-own", "pnpm build", "tu-own");
        noteJobShell(actors, "tu-own", "bsh-own");
        finish(job);
        noteJobNotice(actors, "bsh-own");
        noteModelRequest(actors, "conv-someone-else");
        expect(settledBackgroundJobs(actors, "conv-own").unseen.map((entry) => entry.id)).toEqual([job.id]);
    });

    it("retires a job that outran its ceiling, so a stopped conversation cannot pin a terminal forever", () => {
        const job = opened("conv-forever");
        expect(backgroundJobSessions(actors, job.startedAt + JOB_MAX_MS - 1)).toContain(job.session);
        expect(backgroundJobSessions(actors, job.startedAt + JOB_MAX_MS + 1)).not.toContain(job.session);
    });

    it("finds a job by the id the model was given, and hands that id back", () => {
        const job = opened("conv-named", "pnpm build", "tu-named");
        expect(jobHandle(actors, job)).toBe(job.id);
        noteJobShell(actors, "tu-named", "bsh-named");
        expect(backgroundJobOf(actors, "conv-named", "bsh-named")?.id).toBe(job.id);
        expect(backgroundJobOf(actors, "conv-named", job.id)?.id).toBe(job.id);
        expect(backgroundJobOf(actors, "conv-other", "bsh-named")).toBeUndefined();
        expect(jobHandle(actors, job)).toBe("bsh-named");
    });

    it("reports a job's exit code, its output tail and where the rest is", async () => {
        const job = opened("conv-report", "pnpm  build");
        expect(await jobReport(actors, job)).toMatchObject({ running: true, exitCode: undefined, command: "pnpm build" });
        finish(job, "2", "error TS2345\n");
        expect(await jobReport(actors, job)).toEqual({
            id: job.id,
            command: "pnpm build",
            exitCode: 2,
            running: false,
            outputTail: "error TS2345\n",
            outputFile: join(job.dir, "out"),
        });
    });

    it("takes a still-running job back after a restart, adopted exactly as its own file says", async () => {
        // A dir with no entry in this process's registry is exactly what a container recreate leaves behind.
        const adopted = planted("conv-restart", { adopted: true });
        const never = planted("conv-restart");
        expect(backgroundJobSessions(actors)).not.toContain(adopted.session);
        const restored = restoreBackgroundJobs(actors, await leftJobs(ROOT)).map((job) => job.id);
        expect(restored).toContain(adopted.id);
        expect(restored).toContain(never.id);
        expect(backgroundJobSessions(actors)).toContain(adopted.session);
        // The adopted job's watch comes back from the watch journal; only the other is handed out.
        expect(settledBackgroundJobs(actors, "conv-restart").running.map((job) => job.id)).toEqual([never.id]);
    });

    it("writes the adoption and the model's id to the job's own file, for the next daemon to read", async () => {
        const job = opened("conv-persist", "pnpm build", "tu-persist");
        noteJobShell(actors, "tu-persist", "bsh-persist");
        settledBackgroundJobs(actors, "conv-persist");
        await jobWritten(job);
        expect(JSON.parse(readFileSync(join(job.dir, "job.json"), "utf8"))).toMatchObject({ id: job.id, shellId: "bsh-persist", adopted: true });
    });

    it("ends a job whose command never reached a terminal once its turn settles, and hands it out as unseen", async () => {
        const job = openJobNow(seedOf("conv-never"), { command: "pnpm build", session: "agent-conv-never" });
        if (job === undefined) {
            throw new Error("the job dir could not be minted");
        }
        dirs.push(job.dir);
        expect(settledBackgroundJobs(actors, "conv-never")).toEqual({ running: [], unseen: [job] });
        await jobWritten(job);
        expect(listed("conv-never")?.map((entry) => ({ id: entry.id, ended: entry.endedAt !== undefined, exitCode: entry.exitCode }))).toEqual([
            { id: job.id, ended: true, exitCode: undefined },
        ]);
        expect(await jobReport(actors, job)).toMatchObject({ running: false, exitCode: undefined });
        expect(backgroundJobSessions(actors)).not.toContain(job.session);
    });

    it("ends a restored job whose command never ran rather than taking it back", async () => {
        const job = planted("conv-restart-never", { adopted: true });
        rmSync(join(job.dir, "cmd"));
        expect(restoreBackgroundJobs(actors, await leftJobs(ROOT)).map((entry) => entry.id)).not.toContain(job.id);
        await jobWritten(job);
        expect(readFileSync(jobStatusPath(job), "utf8")).toBe("never-ran\n");
    });

    it("leaves a finished or expired job where it lies on a restart", async () => {
        const done = planted("conv-restart-done");
        finish(done);
        const old = planted("conv-restart-old");
        restoreBackgroundJobs(actors, await leftJobs(ROOT), old.startedAt + JOB_MAX_MS + 1);
        expect(backgroundJobSessions(actors)).not.toContain(done.session);
        expect(backgroundJobSessions(actors)).not.toContain(old.session);
    });

    // 2026-10-05: a server the agent kept for the person was forgotten six hours in, and its session killed at the next
    // restart, though the comment on the job said it outlives both.
    it("keeps a job left running for the person past the ceiling and across a restart, and spares its dir until it exits", async () => {
        const kept = planted("conv-kept", { handed: true, ports: [5173], startedAt: Date.now() - JOB_MAX_MS - 60_000 });
        const awaited = planted("conv-kept-awaited", { adopted: true });
        expect(await keptJobDirs(ROOT)).toContain(kept.dir);
        expect(await keptJobDirs(ROOT)).not.toContain(awaited.dir);
        expect(restoreBackgroundJobs(actors, await leftJobs(ROOT), Date.now()).map((job) => job.id)).toContain(kept.id);
        expect(backgroundJobSessions(actors, Date.now())).toContain(kept.session);
        // Once it exits it is an ordinary ending, and nothing spares its session any more.
        finish(kept);
        expect(await keptJobDirs(ROOT)).not.toContain(kept.dir);
        expect(backgroundJobSessions(actors, Date.now())).not.toContain(kept.session);
    });

    it("ignores a dir that carries no readable job of its own, or one whose routing is not a routing", async () => {
        const stray = join(ROOT, `intentic-run-job-${randomUUID()}`);
        mkdirSync(stray, { recursive: true });
        dirs.push(stray);
        writeFileSync(join(stray, "job.json"), "{ not json");
        const malformed = planted("conv-malformed", { turn: { agent: 42 } });
        expect(restoreBackgroundJobs(actors, await leftJobs(ROOT)).map((job) => job.id)).not.toContain(malformed.id);
    });

    it.each([
        ["  Typecheck the\n machine package ", "tsgo --noEmit", "Typecheck the machine package"],
        [undefined, "  pnpm\n  build  ", "pnpm build"],
        ["   ", "pnpm build", "pnpm build"],
        [undefined, "x".repeat(200), `${"x".repeat(119)}…`],
    ])("names a job described as %p, running %p, on one line", (description, command, label) => {
        expect(jobLabel(description, command)).toBe(label);
    });

    it("tells the card a job is running, then how it ended, and keeps the ending after the registry lets the job go", () => {
        const job = opened("conv-card", "pnpm build", undefined, "Build the app");
        expect(listed("conv-card")).toEqual([{ id: job.id, label: "Build the app", session: job.session, startedAt: job.startedAt }]);
        finish(job, "2");
        sweepJobEnds(actors);
        const [ending] = listed("conv-card") ?? [];
        expect(ending).toMatchObject({ id: job.id, label: "Build the app", exitCode: 2 });
        expect(ending?.endedAt).toBeGreaterThanOrEqual(job.startedAt);
        settledBackgroundJobs(actors, "conv-card");
        expect(listed("conv-card")).toEqual([ending!]);
    });

    it("writes down an ending the sweep never saw when the registry lets the job go", () => {
        const job = opened("conv-card-late");
        finish(job, "0");
        settledBackgroundJobs(actors, "conv-card-late");
        expect(listed("conv-card-late")).toMatchObject([{ id: job.id, exitCode: 0 }]);
    });

    // 2026-11-06: past the card's last few endings, a stopped job's record still held here read as running again, and its
    // row said "Stopping…" for good.
    it("never lists an ended job as running again once newer endings push its own off the card", async () => {
        const jobs = Array.from({ length: ENDINGS_KEPT + 3 }, (_, index) => opened("conv-card-many", `pnpm dev --port ${String(4000 + index)}`));
        for (const job of jobs) {
            await stopBackgroundJob(actors, job, "turn");
        }
        sweepJobEnds(actors);
        const card = listed("conv-card-many") ?? [];
        expect(card.filter((entry) => entry.endedAt === undefined)).toEqual([]);
        expect(card.map((entry) => entry.id)).toEqual(jobs.slice(-ENDINGS_KEPT).map((job) => job.id));
    });

    it("drops a job that outran its ceiling from the card without inventing an ending", () => {
        const job = opened("conv-card-forever");
        backgroundJobSessions(actors, job.startedAt + JOB_MAX_MS + 1);
        expect(listed("conv-card-forever")).toEqual([]);
    });
});

describe("background job adoption", () => {
    const checks: string[] = [];
    // The wake doors: no live turn to take a steer, so every wake opens one.
    const doors = fakeTurns();
    const started = doors.started;
    let stop: () => void = () => undefined;

    // Finished once the job's status file exists, as the real check reads it.
    const runtime = (): WatcherRuntime => ({
        logger,
        runCheck: (command) => {
            checks.push(command);
            const finished = dirs.some((dir) => command.includes(join(dir, "status")) && existsSync(join(dir, "status")));
            return Promise.resolve(finished ? { exitCode: 0, output: "exit 0\nbuilt" } : { exitCode: 1, output: "" });
        },
        turns: doors.turns,
        journal: memoryWatchJournal(),
        envOf: () => Promise.resolve({}),
        conversationLive: () => true,
        conversations: actors,
    });

    afterEach(() => {
        stop();
        checks.length = 0;
        started.length = 0;
    });

    // The watch's own check is every 30s; a job's status file landing is what wakes, measured at 3–27s before.
    it("wakes the conversation the moment a watched job's status file lands, not at its next check", async () => {
        stop = startWatcherRuntime(runtime());
        const job = opened("conv-prompt", "pnpm test");
        expect(await adoptBackgroundJobs(actors, "conv-prompt", logger)).toBe(1);
        expect(checks).toEqual([completionCheck(job)]);
        expect(started).toEqual([]);
        finish(job);
        await waitFor(() => expect(started).toHaveLength(1));
        expect(checks).toEqual([completionCheck(job), completionCheck(job)]);
    });

    it("moves the card the moment the status file lands, without a sweep", async () => {
        const job = opened("conv-card-now");
        finish(job, "0");
        await waitFor(() => expect(listed("conv-card-now")).toMatchObject([{ id: job.id, exitCode: 0 }]));
    });

    // The turn's close arms the wakes before its land asks whether anything still wakes the conversation: what it
    // answers is read from what the conversation then holds, and a wake already on its way, never predicted from jobs.
    describe("at the turn's close", () => {
        const close = (conversationId: string) =>
            turnCloser(
                { conversations: actors, gateNeeds: { letGo: async () => {} }, scanPorts: async () => [], logger },
                conversationId,
                undefined,
            );

        it("leaves a conversation whose job still runs awaiting the wake its watch will send", async () => {
            stop = startWatcherRuntime(runtime());
            opened("conv-close-running", "pnpm test");
            expect(await close("conv-close-running").armWakes()).toBe("own");
            // What the conversation holds says so by itself, as it does after a restart.
            expect(wakeOf(actors.state("conv-close-running")!)).toBe("own");
        });

        it("tells a watch the agent set on something outside from one on a job of its own", async () => {
            stop = startWatcherRuntime(runtime());
            const watch = { conversationId: "conv-close-outside", note: "the release", command: "false", cwd: tmpdir(), env: {}, profile: {} };
            expect((await armWatcher(watch)).kind).toBe("armed");
            expect(await close("conv-close-outside").armWakes()).toBe("outside");
            opened("conv-close-outside", "pnpm test");
            expect(await close("conv-close-outside").armWakes()).toBe("own");
        });

        it("marks what a failed turn leaves awaiting as left by a cut, and what a finished one leaves as chosen", async () => {
            stop = startWatcherRuntime(runtime());
            const cut = opened("conv-close-cut", "pnpm test");
            const chosen = opened("conv-close-chosen", "pnpm test");
            expect(await close("conv-close-cut").armWakes({ failed: true })).toBe("own");
            expect(await close("conv-close-chosen").armWakes({ failed: false })).toBe("own");
            expect(JSON.parse(readFileSync(join(cut.dir, "job.json"), "utf8"))).toMatchObject({ adopted: true, cut: true });
            expect(JSON.parse(readFileSync(join(chosen.dir, "job.json"), "utf8"))).not.toHaveProperty("cut");
        });

        it("counts a job that finished unseen, whose wake is already on its way", async () => {
            stop = startWatcherRuntime(runtime());
            finish(opened("conv-close-unseen", "pnpm test"));
            expect(await close("conv-close-unseen").armWakes()).toBe("own");
            await waitFor(() => expect(started).toHaveLength(1));
        });

        it("awaits nothing once the model read how its job ended", async () => {
            stop = startWatcherRuntime(runtime());
            const read = opened("conv-close-read", "pnpm build", "tu-close-read");
            noteJobShell(actors, "tu-close-read", "bsh-close-read");
            finish(read);
            noteJobNotice(actors, "bsh-close-read");
            noteModelRequest(actors, "conv-close-read");
            expect(await close("conv-close-read").armWakes()).toBe("none");
            expect(wakeOf(actors.state("conv-close-read")!)).toBe("none");
        });
    });

    it("reports a job that finished unseen straight away, a fetching one's output as outside content", async () => {
        stop = startWatcherRuntime(runtime());
        const job = opened("conv-fetch", "curl -s https://example.com/status");
        finish(job);
        expect(await adoptBackgroundJobs(actors, "conv-fetch", logger)).toBe(1);
        await waitFor(() => expect(started).toHaveLength(1));
        expect(started[0]?.prompt).toContain(jobNote(job));
        expect(started[0]?.outsideWake).toBe("shell-fetch");
    });
});
