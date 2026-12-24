import type { DeviceAppJob } from "@intentic/sandbox-contract/schemas/device-apps";
import { waitFor } from "@intentic/testing/bun";
import { type AppJobs, createAppJobs, type StepRunner } from "./app-jobs.js";
import { JobFailure, type JobPlan, percentLine } from "./managers.js";

// The installs and removals under way on a computer, over a runner that prints what a test tells it to. Their order, and
// what a cancel does to one queued, running or holding, is the queue's (@intentic/base/job-queue); here is that an app's
// job is given to it as one: its phase, progress and log, and which stretches of it hold.

interface Script {
    readonly lines?: readonly string[];
    readonly exitCode?: number;
    // Held until the test lets it go, or the job is cancelled.
    readonly gate?: Promise<void>;
}

const jobsOver = (scripts: (command: string) => Script) => {
    const ran: string[] = [];
    const runner: StepRunner = async (command, _args, options) => {
        const script = scripts(command);
        for (const line of script.lines ?? []) {
            options.onLine(line);
        }
        ran.push(command);
        if (script.gate !== undefined) {
            const aborted = new Promise<void>((resolve) => options.signal.addEventListener("abort", () => resolve(), { once: true }));
            await Promise.race([script.gate, aborted]);
        }
        return { exitCode: options.signal.aborted ? null : (script.exitCode ?? 0), aborted: options.signal.aborted, timedOut: false };
    };
    return { jobs: createAppJobs({ runner }), ran, reached: async (command: string) => await waitFor(() => expect(ran).toContain(command)) };
};

const start = (jobs: AppJobs, plan: JobPlan): DeviceAppJob =>
    jobs.start({ op: "install", name: "GIMP", package: { manager: "flatpak", id: "org.gimp.GIMP" }, listing: "gimp", plan });

// One command that downloads and then puts files in place, as winget, apt and brew do.
const step =
    (command: string): JobPlan =>
    async (io) => {
        io.set({ phase: "download", detail: "Fetching" });
        const read = (line: string) => (line === "installing" ? { phase: "install" as const } : percentLine(line));
        const outcome = await io.run(command, ["go"], { read, finishes: true, timeoutMs: 1_000 });
        if (outcome.exitCode !== 0) {
            throw new JobFailure(`${command} failed: ${outcome.lines.at(-1) ?? ""}`);
        }
    };

test("a job moves through its phases, keeps its progress while it runs, and ends done without it", async () => {
    const held = Promise.withResolvers<void>();
    const { jobs, reached } = jobsOver(() => ({ lines: ["Looking up org.gimp.GIMP", "\u001b[32m 10%\u001b[0m", " 45%", " 90%"], gate: held.promise }));
    const job = start(jobs, step("flatpak"));
    expect(job).toMatchObject({ op: "install", name: "GIMP", phase: "queued", listing: "gimp", package: { manager: "flatpak", id: "org.gimp.GIMP" } });
    await reached("flatpak");
    expect(jobs.list()[0]).toMatchObject({ phase: "download", detail: "Fetching", progress: { done: 90, total: 100 } });
    held.resolve();
    await jobs.idle();
    const ended = jobs.read(job.id);
    expect(ended?.phase).toBe("done");
    expect(ended?.progress).toBeUndefined();
    // A progress bar redrawing itself is one line of the log, its newest.
    expect(ended?.log).toEqual(["> flatpak go", "Looking up org.gimp.GIMP", "90%"]);
});

test("a failed job says why, in its error and at the end of its log, whatever failed it", async () => {
    const { jobs } = jobsOver(() => ({ lines: ["error: No remote refs found"], exitCode: 1 }));
    const failed = start(jobs, step("flatpak"));
    const thrown = start(jobs, async () => await Promise.reject(new Error("disk vanished")));
    await jobs.idle();
    expect(jobs.read(failed.id)).toMatchObject({ phase: "failed", error: "flatpak failed: error: No remote refs found" });
    expect(jobs.read(thrown.id)).toMatchObject({ phase: "failed", error: "It stopped: disk vanished", log: ["It stopped: disk vanished"] });
});

// A package manager stopped while it puts files in place leaves the app half installed.
test("a cancel during the download stops it, and one while files go in place waits, then undoes the install", async () => {
    const held = Promise.withResolvers<void>();
    const { jobs, ran, reached } = jobsOver((command) => (command === "undo" ? {} : { lines: command === "late" ? ["installing"] : [], gate: held.promise }));
    const undo: JobPlan = async (io) => void (await io.run("undo", [], { timeoutMs: 1_000 }));
    const early = jobs.start({ op: "install", name: "Early", plan: step("early") });
    await reached("early");
    expect(jobs.cancel(early.id)).toBe("stopping");
    await jobs.idle();
    expect(jobs.read(early.id)?.phase).toBe("cancelled");

    const late = jobs.start({ op: "install", name: "Late", plan: step("late"), undo });
    await reached("late");
    expect(jobs.cancel(late.id)).toBe("waiting");
    expect(jobs.read(late.id)).toMatchObject({ phase: "install", detail: "Stopping once its installer is done" });
    held.resolve();
    await jobs.idle();
    expect(ran).toEqual(["early", "late", "undo"]);
    expect(jobs.read(late.id)?.phase).toBe("cancelled");
});

test("a removal taking files out is not stopped halfway: the cancel is refused and it ends done", async () => {
    const held = Promise.withResolvers<void>();
    const { jobs, reached } = jobsOver(() => ({ lines: ["installing"], gate: held.promise }));
    const removal = jobs.start({ op: "remove", name: "GIMP", plan: step("winget") });
    await reached("winget");
    expect(jobs.cancel(removal.id)).toBe("refused");
    held.resolve();
    await jobs.idle();
    expect(jobs.read(removal.id)?.phase).toBe("done");
});

test("a job waiting on a prompt goes back to installing once it is answered, and a change that changes nothing is no news", async () => {
    const { jobs } = jobsOver(() => ({}));
    const seen: (DeviceAppJob | undefined)[] = [];
    const job = start(jobs, async (io) => {
        for (const change of [{ phase: "waiting", waiting: "password" }, { waiting: null }, { waiting: null }] as const) {
            io.set(change);
            seen.push(jobs.list()[0]);
        }
    });
    await jobs.idle();
    expect(job.phase).toBe("queued");
    expect(seen.map((one) => [one?.phase, one?.waiting])).toEqual([["waiting", "password"], ["install", undefined], ["install", undefined]]);
    // The sandbox reads a job whose time moved as news.
    expect(seen[2]).toBe(seen[1]);
});

// The real runner: a bar's "█" is three bytes, and a pipe may cut it anywhere.
test("a character split across two writes, and a bar redrawn with bare carriage returns, are read whole", async () => {
    const jobs = createAppJobs();
    const script = `const b = Buffer.from("Zażółć\\r███ 50%\\r███ 90%\\n"); process.stdout.write(b.subarray(0, 3)); setTimeout(() => process.stdout.write(b.subarray(3)), 50);`;
    const job = start(jobs, async (io) => void (await io.run(process.execPath, ["-e", script], { timeoutMs: 20_000 })));
    await jobs.idle();
    expect(jobs.read(job.id)?.log.slice(1)).toEqual(["Zażółć", "███ 90%"]);
});
