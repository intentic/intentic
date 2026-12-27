import type { AppJob } from "@intentic/sandbox-contract/schemas/native-apps";
import type { AptRunner, CommandRunner } from "./apt.js";
import type { AptStatus } from "./apt-status.js";
import { type AppJobs, createJobs, JobFailure, type JobSpec } from "./jobs.js";

interface Call {
    readonly args: readonly string[];
    readonly status: (status: AptStatus) => void;
    readonly finish: (code?: number, output?: string) => void;
    stopped: boolean;
}

// apt-get as a test drives it: each call waits until the test finishes it, or a cancel stops it.
const fakeApt = () => {
    const calls: Call[] = [];
    const waiting: (() => void)[] = [];
    const apt: AptRunner = (args, onStatus) => {
        let settle: (ran: { code: number; output: string }) => void = () => undefined;
        const done = new Promise<{ code: number; output: string }>((resolve) => {
            settle = resolve;
        });
        const call: Call = { args, status: onStatus, finish: (code = 0, output = "") => settle({ code, output }), stopped: false };
        calls.push(call);
        for (const wake of waiting.splice(0)) {
            wake();
        }
        return {
            done,
            stop: () => {
                call.stopped = true;
                settle({ code: 130, output: "stopped" });
            },
        };
    };
    const nth = async (count: number): Promise<Call> => {
        while (calls.length < count) {
            await new Promise<void>((resolve) => waiting.push(resolve));
        }
        const call = calls[count - 1];
        if (call === undefined) {
            throw new Error("no such call");
        }
        return call;
    };
    return { apt, calls, nth };
};

const noCommand: CommandRunner = () => ({ done: Promise.resolve({ code: 0, output: "" }), stop: () => undefined });

const mark = { color: "#5C5543" };

const setUp = (now?: () => number, told: (job: AppJob) => void = () => undefined) => {
    const fake = fakeApt();
    let published = 0;
    const held: string[] = [];
    const ended: AppJob[] = [];
    const jobs: AppJobs = createJobs({
        apt: fake.apt,
        command: noCommand,
        download: async () => undefined,
        publish: () => {
            published += 1;
        },
        hold: (label) => {
            held.push(label);
            return () => void held.splice(held.indexOf(label), 1);
        },
        ...(now === undefined ? {} : { now }),
        ended: (job) => {
            ended.push(job);
            told(job);
        },
    });
    return { fake, jobs, ended, held, published: () => published };
};

// An install's shape: a download apt stops, then a dpkg stretch a cancel waits out.
const install = (undone: string[] = []): JobSpec => ({
    op: "install",
    name: "GIMP",
    mark,
    listing: "gimp",
    work: async (context) => {
        context.move({ phase: "download", progress: { done: 0, total: 100 } });
        await context.apt(["install", "--download-only", "gimp"], (status) => {
            if (status.kind === "download") {
                context.move({ progress: { done: status.percent, total: 100 } });
            }
        });
        context.move({ phase: "install", progress: undefined, detail: "Installing GIMP" });
        await context.hold(() => context.apt(["install", "gimp"]));
        return { key: "debian:gimp" };
    },
    undo: async (context) => {
        undone.push("gimp");
        await context.apt(["remove", "-y", "gimp"]);
    },
});

describe("createJobs", () => {
    test("moves a job through its phases to done, with its progress on the way", async () => {
        const { fake, jobs, ended, held, published } = setUp();
        const job = jobs.start(install());
        expect(job.phase).toBe("queued");
        // Work under way from the press to its end, so a restart waits for it.
        expect(held).toEqual(["installing GIMP"]);
        const download = await fake.nth(1);
        download.status({ kind: "download", percent: 40, words: "" });
        expect(jobs.get(job.id)).toMatchObject({ phase: "download", progress: { done: 40, total: 100 } });
        download.finish();
        const dpkg = await fake.nth(2);
        expect(jobs.get(job.id)).toMatchObject({ phase: "install", detail: "Installing GIMP" });
        expect(jobs.get(job.id)?.progress).toBeUndefined();
        dpkg.finish();
        await jobs.idle();
        expect(jobs.get(job.id)).toMatchObject({ phase: "done", key: "debian:gimp", fixable: false });
        expect(ended.map((each) => each.phase)).toEqual(["done"]);
        expect(held).toEqual([]);
        expect(published()).toBeGreaterThanOrEqual(3);
    });

    test("runs one job at a time: the second waits queued until the first ends", async () => {
        const { fake, jobs } = setUp();
        const first = jobs.start(install());
        const second = jobs.start({ ...install(), name: "Inkscape", listing: "inkscape" });
        (await fake.nth(1)).finish();
        await fake.nth(2);
        expect(jobs.get(second.id)?.phase).toBe("queued");
        (await fake.nth(2)).finish();
        await fake.nth(3);
        expect(jobs.get(first.id)?.phase).toBe("done");
        expect(jobs.get(second.id)?.phase).toBe("download");
    });

    test("cancels a queued job at once, and its work never runs", async () => {
        const { fake, jobs } = setUp();
        jobs.start(install());
        const second = jobs.start(install());
        await jobs.cancel(second.id);
        expect(jobs.get(second.id)?.phase).toBe("cancelled");
        (await fake.nth(1)).finish();
        (await fake.nth(2)).finish();
        await jobs.idle();
        expect(fake.calls).toHaveLength(2);
    });

    test("stops a download apt is doing, then runs the undo", async () => {
        const { fake, jobs } = setUp();
        const undone: string[] = [];
        const job = jobs.start(install(undone));
        const download = await fake.nth(1);
        await jobs.cancel(job.id);
        expect(download.stopped).toBe(true);
        (await fake.nth(2)).finish();
        await jobs.idle();
        expect(jobs.get(job.id)?.phase).toBe("cancelled");
        // The undo ran, as a cancel's always does; the source's own undo checks whether dpkg had touched anything.
        expect(undone).toEqual(["gimp"]);
        expect(fake.calls.map((call) => call.args.join(" "))).toEqual(["install --download-only gimp", "remove -y gimp"]);
    });

    test("waits out dpkg on a cancel, then undoes what it installed", async () => {
        const { fake, jobs } = setUp();
        const undone: string[] = [];
        const job = jobs.start(install(undone));
        (await fake.nth(1)).finish();
        const dpkg = await fake.nth(2);
        await jobs.cancel(job.id);
        expect(dpkg.stopped).toBe(false);
        expect(jobs.get(job.id)).toMatchObject({ phase: "install", detail: "Stopping once the package manager is done" });
        dpkg.finish();
        (await fake.nth(3)).finish();
        await jobs.idle();
        expect(undone).toEqual(["gimp"]);
        expect(jobs.get(job.id)?.phase).toBe("cancelled");
    });

    test("refuses to cancel a removal under way, and says an unknown job is gone", async () => {
        const { fake, jobs } = setUp();
        const removal = jobs.start({ op: "remove", name: "GIMP", mark, work: async (context) => void (await context.hold(() => context.apt(["remove", "-y", "gimp"]))) });
        await fake.nth(1);
        await expect(jobs.cancel(removal.id)).rejects.toMatchObject({ kind: "refused" });
        await expect(jobs.cancel("apt-nope")).rejects.toMatchObject({ kind: "unknown" });
        (await fake.nth(1)).finish();
        await jobs.idle();
        expect(jobs.get(removal.id)?.phase).toBe("done");
    });

    test("ends a failed step as failed, fixable, with apt's output in its log", async () => {
        const { fake, jobs } = setUp();
        const job = jobs.start({
            op: "install",
            name: "GIMP",
            mark,
            work: async (context) => {
                const ran = await context.apt(["install", "gimp"]);
                throw new JobFailure("Installing GIMP failed (apt-get exit 100): E: Broken packages", `${ran.output}\nE: Broken packages`);
            },
        });
        (await fake.nth(1)).finish(100, "Reading package lists...");
        await jobs.idle();
        expect(jobs.get(job.id)).toMatchObject({ phase: "failed", fixable: true, error: "Installing GIMP failed (apt-get exit 100): E: Broken packages" });
        expect(jobs.logOf(job.id)).toContain("$ apt-get install gimp");
        expect(jobs.logOf(job.id)).toContain("E: Broken packages");
    });

    test("lets go of the restart it holds back, and runs the next, when whoever is told of an ending throws", async () => {
        const { fake, jobs, held } = setUp(undefined, ({ name }) => {
            if (name === "GIMP") {
                throw new Error("could not read the packages again");
            }
        });
        jobs.start({ ...install(), work: async () => undefined });
        const next = jobs.start({ ...install(), name: "Notes", work: async (context) => void (await context.apt(["install", "notes"])) });
        (await fake.nth(1)).finish();
        await jobs.idle();
        expect(jobs.get(next.id)?.phase).toBe("done");
        expect(held).toEqual([]);
    });

    test("keeps an ended job a short while, and a failed one longer", async () => {
        let at = 1_000_000;
        const { fake, jobs } = setUp(() => at);
        const done = jobs.start({ op: "install", name: "Done", mark, work: async () => undefined });
        const failed = jobs.start({
            op: "install",
            name: "Failed",
            mark,
            work: async () => {
                throw new Error("no");
            },
        });
        await jobs.idle();
        expect(fake.calls).toHaveLength(0);
        expect(jobs.list().map((job) => job.id)).toEqual([done.id, failed.id]);
        at += 3 * 60_000;
        expect(jobs.list().map((job) => job.id)).toEqual([failed.id]);
        at += 30 * 60_000;
        expect(jobs.list()).toEqual([]);
    });

    test("a follower is told every move of a job, and then how it ended", async () => {
        const { fake, jobs } = setUp();
        const job = jobs.start({
            op: "install",
            name: "Notes",
            mark,
            work: async (context) => {
                context.move({ phase: "install", detail: "Installing Notes" });
                await context.apt(["install", "notes"]);
                return { key: "debian:notes" };
            },
        });
        const phases: string[] = [];
        const ended = jobs.follow(job.id, ({ phase }) => void phases.push(phase));
        (await fake.nth(1)).finish();
        expect(await ended).toMatchObject({ phase: "done", key: "debian:notes" });
        expect(phases).toEqual(["queued", "install", "done"]);
        // One that ended already is told at once.
        expect(await jobs.follow(job.id, () => undefined)).toMatchObject({ phase: "done" });
        await expect(jobs.follow("apt-none", () => undefined)).rejects.toThrow("not under way");
    });

    test("a follower learns of a failure as an ended job, not as an error", async () => {
        const { fake, jobs } = setUp();
        const job = jobs.start({
            op: "install",
            name: "Notes",
            mark,
            work: async () => await Promise.reject(new JobFailure("Debian does not have it.", "")),
        });
        expect(await jobs.follow(job.id, () => undefined)).toMatchObject({ phase: "failed", error: "Debian does not have it." });
        expect(fake.calls).toEqual([]);
    });
});
