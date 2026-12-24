import type { DeviceAppJob } from "@intentic/sandbox-contract/schemas/device-apps";
import { type AppJobs, createAppJobs, type StepRunner } from "./app-jobs.js";
import { JobFailure, type JobPlan, percentLine } from "./managers.js";

// The installs and removals under way on a computer, over a runner that prints what a test tells it to: one at a time,
// each with its phase, progress and log, cancellable while queued or running.

interface Script {
    readonly lines?: readonly string[];
    readonly exitCode?: number;
    // Held until the test lets it go, or the job is cancelled.
    readonly gate?: Promise<void>;
}

const fakeRunner = (scripts: (command: string, args: readonly string[]) => Script) => {
    const ran: string[] = [];
    const runner: StepRunner = async (command, args, options) => {
        ran.push([command, ...args].join(" "));
        const script = scripts(command, args);
        for (const line of script.lines ?? []) {
            options.onLine(line);
        }
        if (script.gate !== undefined) {
            const aborted = new Promise<void>((resolve) => options.signal.addEventListener("abort", () => resolve(), { once: true }));
            await Promise.race([script.gate, aborted]);
        }
        return { exitCode: options.signal.aborted ? null : (script.exitCode ?? 0), aborted: options.signal.aborted, timedOut: false };
    };
    return { runner, ran };
};

const gate = () => {
    let open = (): void => undefined;
    const closed = new Promise<void>((resolve) => {
        open = resolve;
    });
    return { closed, open };
};

const step =
    (command: string): JobPlan =>
    async (io) => {
        io.set({ phase: "download", detail: "Fetching" });
        const outcome = await io.run(command, ["go"], { read: percentLine, timeoutMs: 1_000 });
        if (outcome.exitCode !== 0) {
            throw new JobFailure(`${command} failed: ${outcome.lines.at(-1) ?? ""}`);
        }
    };

const start = (jobs: AppJobs, plan: JobPlan, name = "GIMP"): DeviceAppJob =>
    jobs.start({ op: "install", name, package: { manager: "flatpak", id: "org.gimp.GIMP" }, listing: "gimp", plan });

test("a job moves through its phases, keeps its progress while it runs, and ends done without it", async () => {
    const held = gate();
    const { runner } = fakeRunner(() => ({ lines: ["Looking up org.gimp.GIMP", "\u001b[32m 10%\u001b[0m", " 45%", " 90%"], gate: held.closed }));
    const jobs = createAppJobs({ runner });
    const job = start(jobs, step("flatpak"));
    expect(job).toMatchObject({ op: "install", name: "GIMP", phase: "queued", listing: "gimp", package: { manager: "flatpak", id: "org.gimp.GIMP" } });
    await Bun.sleep(5);
    expect(jobs.list()[0]).toMatchObject({ phase: "download", detail: "Fetching", progress: { done: 90, total: 100 } });
    held.open();
    await jobs.idle();
    const ended = jobs.read(job.id);
    expect(ended?.phase).toBe("done");
    expect(ended?.progress).toBeUndefined();
    // A progress bar redrawing itself is one line of the log, its newest.
    expect(ended?.log).toEqual(["> flatpak go", "Looking up org.gimp.GIMP", "90%"]);
});

test("a failed job says why, in its error and at the end of its log", async () => {
    const { runner } = fakeRunner(() => ({ lines: ["error: No remote refs found similar to 'org.gimp.GIMPP'"], exitCode: 1 }));
    const jobs = createAppJobs({ runner });
    const job = start(jobs, step("flatpak"));
    await jobs.idle();
    const ended = jobs.read(job.id);
    expect(ended?.phase).toBe("failed");
    expect(ended?.error).toBe("flatpak failed: error: No remote refs found similar to 'org.gimp.GIMPP'");
    expect(ended?.log.at(-1)).toBe(ended?.error);
});

test("a job that throws something other than a failure it named is still reported as stopped", async () => {
    const jobs = createAppJobs({ runner: fakeRunner(() => ({})).runner });
    const job = start(jobs, async () => {
        throw new Error("disk vanished");
    });
    await jobs.idle();
    expect(jobs.read(job.id)?.error).toBe("It stopped: disk vanished");
});

// Two package managers, or one twice, fight over the same lock: a second job waits for the first.
test("jobs run one at a time, and one cancelled while queued never runs", async () => {
    const held = gate();
    const { runner, ran } = fakeRunner((command) => (command === "first" ? { gate: held.closed } : {}));
    const jobs = createAppJobs({ runner });
    const first = start(jobs, step("first"));
    const second = start(jobs, step("second"), "Inkscape");
    const third = start(jobs, step("third"), "Krita");
    await Bun.sleep(5);
    expect(ran).toEqual(["first go"]);
    expect(jobs.read(second.id)?.phase).toBe("queued");
    expect(jobs.cancel(third.id)).toBe("dropped");
    expect(jobs.read(third.id)?.phase).toBe("cancelled");
    held.open();
    await jobs.idle();
    expect(ran).toEqual(["first go", "second go"]);
    expect([first, second, third].map((job) => jobs.read(job.id)?.phase)).toEqual(["done", "done", "cancelled"]);
    expect(jobs.cancel(first.id)).toBe("over");
    expect(jobs.cancel("job-nope")).toBe("over");
});

test("cancelling a running job stops its command and ends it cancelled", async () => {
    const { runner } = fakeRunner(() => ({ gate: new Promise(() => undefined) }));
    const jobs = createAppJobs({ runner });
    const job = start(jobs, step("flatpak"));
    await Bun.sleep(5);
    expect(jobs.cancel(job.id)).toBe("stopping");
    await jobs.idle();
    expect(jobs.read(job.id)?.phase).toBe("cancelled");
});

// One command that downloads and then puts files in place, as winget, apt and brew do.
const wholeStep =
    (command: string): JobPlan =>
    async (io) => {
        io.set({ phase: "download" });
        const read = (line: string) => (line === "installing" ? { phase: "install" as const } : undefined);
        const outcome = await io.run(command, ["go"], { read, finishes: true, timeoutMs: 1_000 });
        if (outcome.exitCode !== 0) {
            throw new JobFailure(`${command} was stopped`);
        }
    };

// A package manager stopped while it puts files in place leaves the app half installed.
test("a cancel during the download stops it, and one while files go in place waits, then undoes the install", async () => {
    const held = gate();
    const { runner, ran } = fakeRunner((command) => (command === "undo" ? {} : { lines: command === "late" ? ["installing"] : [], gate: held.closed }));
    const jobs = createAppJobs({ runner });
    const undo: JobPlan = async (io) => {
        await io.run("undo", [], { timeoutMs: 1_000 });
    };
    const early = jobs.start({ op: "install", name: "Early", plan: wholeStep("early"), undo: async () => undefined });
    await Bun.sleep(5);
    expect(jobs.cancel(early.id)).toBe("stopping");
    await jobs.idle();
    expect(jobs.read(early.id)?.phase).toBe("cancelled");

    const late = jobs.start({ op: "install", name: "Late", plan: wholeStep("late"), undo });
    await Bun.sleep(5);
    expect(jobs.cancel(late.id)).toBe("waiting");
    await Bun.sleep(5);
    expect(jobs.read(late.id)).toMatchObject({ phase: "install", detail: "Stopping once its installer is done" });
    expect(ran).toEqual(["early go", "late go"]);
    held.open();
    await jobs.idle();
    expect(ran).toEqual(["early go", "late go", "undo"]);
    expect(jobs.read(late.id)?.phase).toBe("cancelled");
});

test("a removal taking files out is not stopped halfway: the cancel is refused and it ends done", async () => {
    const held = gate();
    const { runner } = fakeRunner(() => ({ lines: ["installing"], gate: held.closed }));
    const jobs = createAppJobs({ runner });
    const removal = jobs.start({ op: "remove", name: "GIMP", plan: wholeStep("winget") });
    await Bun.sleep(5);
    expect(jobs.cancel(removal.id)).toBe("refused");
    held.open();
    await jobs.idle();
    expect(jobs.read(removal.id)?.phase).toBe("done");
});

test("a job waiting on a prompt goes back to installing once the prompt is answered", async () => {
    const jobs = createAppJobs({ runner: fakeRunner(() => ({})).runner });
    const phases: string[] = [];
    const job = start(jobs, async (io) => {
        io.set({ phase: "waiting", waiting: "password" });
        phases.push(`${jobs.read(job.id)?.phase}/${jobs.read(job.id)?.waiting}`);
        io.set({ waiting: null });
        phases.push(`${jobs.read(job.id)?.phase}/${jobs.read(job.id)?.waiting}`);
    });
    await jobs.idle();
    expect(phases).toEqual(["waiting/password", "install/undefined"]);
});

// The sandbox reads a job whose time moved as news, so a change that changes nothing leaves the time as it was.
test("a change that changes nothing leaves the job's time alone", async () => {
    let now = 1_000;
    const jobs = createAppJobs({ runner: fakeRunner(() => ({})).runner, now: () => now });
    const stamps: string[] = [];
    const job = start(jobs, async (io) => {
        io.set({ phase: "download", detail: "Fetching" });
        stamps.push(jobs.read(job.id)?.updatedAt ?? "");
        now += 5_000;
        io.set({ phase: "download", detail: "Fetching" });
        stamps.push(jobs.read(job.id)?.updatedAt ?? "");
    });
    await jobs.idle();
    expect(stamps[0]).toBe(stamps[1]);
});

test("what the end of a job answers is laid over it, and an ended job is forgotten after an hour", async () => {
    let now = 1_000;
    const seen: string[] = [];
    const jobs = createAppJobs({
        runner: fakeRunner(() => ({})).runner,
        now: () => now,
        ended: async (job) => {
            seen.push(job.phase);
            return { app: "org.gimp.GIMP" };
        },
    });
    const job = start(jobs, step("flatpak"));
    await jobs.idle();
    expect(seen).toEqual(["done"]);
    expect(jobs.read(job.id)?.app).toBe("org.gimp.GIMP");
    now += 61 * 60_000;
    expect(jobs.list()).toEqual([]);
});
