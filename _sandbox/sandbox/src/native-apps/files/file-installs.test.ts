import type { AppJob, AppsState } from "@intentic/sandbox-contract/schemas/native-apps";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { AppRefusal, type AppSource, type FileInstalling } from "../source.js";
import { createFileInstalls, type FileInstallsDeps, type WaitingInstall } from "./file-installs.js";
import type { FoundInstaller } from "./find-installer.js";
import type { DescribedInstaller } from "./installer-facts.js";
import { AfterRestart, WINDOWS_APPS, type WindowsSupport } from "./windows-support.js";

// One install from a file as one job, over a source, a support and a disk that are all fakes: the same job before and after
// the source has it, a second press on the way finds it, and what a cancel, a failure and a restart leave.

const AT = "2026-12-31T10:00:00.000Z";
const SETUP = "Downloads/ToolSetup.exe";
const TOOL: DescribedInstaller = { name: "Tool", mark: { color: "#112233" } };

const sourceJob = (over: Partial<AppJob> = {}): AppJob => ({
    id: "job-7",
    op: "install",
    place: "sandbox",
    source: WINDOWS_APPS,
    name: "ToolSetup",
    mark: { color: "#000000" },
    phase: "waiting",
    window: "0x2a",
    fixable: false,
    startedAt: AT,
    updatedAt: AT,
    ...over,
});
const stateOf = (...jobs: AppJob[]): AppsState => ({ places: [], listings: [], fits: [], installed: [], jobs, sources: [] });

interface World {
    readonly support?: Partial<WindowsSupport>;
    readonly app?: DescribedInstaller;
    readonly files?: Readonly<Record<string, FoundInstaller>>;
    readonly installFile?: NonNullable<AppSource["installFile"]>;
    readonly waiting?: readonly WaitingInstall[];
}

const world = (over: World = {}) => {
    const calls: string[] = [];
    const holds: string[] = [];
    let waiting = over.waiting ?? [];
    const files: Readonly<Record<string, FoundInstaller>> = over.files ?? { [SETUP]: { file: `/w/${SETUP}`, name: "ToolSetup.exe", size: 5, path: SETUP } };
    const source = unstubbed<AppSource>("source", {
        id: WINDOWS_APPS,
        label: "Windows apps",
        installFile:
            over.installFile ??
            (async ({ path }) => {
                calls.push(`install ${path}`);
                return sourceJob();
            }),
        cancel: async ({ id }) => {
            calls.push(`cancel ${id}`);
        },
    });
    const deps: FileInstallsDeps = {
        apps: { source: async () => source, sourceOfFile: async () => source },
        find: async (path) => files[path],
        describe: async () => over.app ?? TOOL,
        bringIn: async (found) => ({
            path: found.path ?? ".intentic/records/artifacts/installers/1/ToolSetup.exe",
            done: async () => {
                calls.push("copy gone");
            },
        }),
        support: { needed: async () => undefined, add: async () => undefined, ready: async () => true, ...over.support },
        waiting: {
            list: async () => waiting,
            change: async (next) => {
                waiting = next(waiting);
            },
        },
        publish: () => undefined,
        hold: (label) => {
            holds.push(label);
            return () => void holds.splice(holds.indexOf(label), 1);
        },
    };
    const installs = createFileInstalls(deps);
    const jobs = (...theirs: AppJob[]): readonly AppJob[] => installs.over(stateOf(...theirs)).jobs;
    return { ...installs, jobs, calls, holds, waiting: () => waiting };
};

const ON_THE_PC = { "pc:1/ToolSetup.exe": { file: "/pc/ToolSetup.exe", name: "ToolSetup.exe", size: 5 } };
const NEEDS = { what: "windows", bytes: 10, restarts: false } as const;

test("the sheet is told what the file is, and what this sandbox lacks for it", async () => {
    const { read } = world({ support: { needed: async (type) => (type === ".exe" ? NEEDS : undefined) } });
    expect(await read(SETUP)).toEqual({ file: "ToolSetup.exe", size: 5, name: "Tool", mark: { color: "#112233" }, build: "windows", support: NEEDS });
    await expect(read("Downloads/gone.exe")).rejects.toThrow("no longer there");
    const broken = world({ app: { ...TOOL, problem: "It is a page." }, support: { needed: async () => NEEDS } });
    expect(await broken.read(SETUP)).not.toHaveProperty("support");
    await expect(broken.install({ path: SETUP, place: "sandbox" }, undefined)).rejects.toThrow("It is a page.");
    const picture = world({ files: { "a.png": { file: "/w/a.png", name: "a.png", size: 1, path: "a.png" } } });
    await expect(picture.read("a.png")).rejects.toThrow("not an installer");
});

test("the source's job is drawn as this install's own, and a second press answers it", async () => {
    const { install, jobs, behind, calls } = world();
    const job = await install({ path: SETUP, place: "sandbox" }, undefined);
    expect(job).toMatchObject({ file: SETUP, name: "Tool", mark: TOOL.mark, phase: "waiting", window: "0x2a", source: WINDOWS_APPS });
    expect(job.id).toStartWith("file-");
    expect((await install({ path: SETUP, place: "sandbox" }, undefined)).id).toBe(job.id);
    expect(calls).toEqual([`install ${SETUP}`]);
    // What the source says of it says the name on the sheet, not the one it made of the file's.
    expect(jobs(sourceJob({ detail: "ToolSetup's installer is waiting for you" }))).toMatchObject([{ name: "Tool", detail: "Tool's installer is waiting for you" }]);
    // The source's own job is drawn once, as this one; another of its jobs is left as it is.
    expect(jobs(sourceJob({ phase: "install" }), sourceJob({ id: "job-8" })).map(({ id, phase }) => [id, phase])).toEqual([
        ["job-8", "waiting"],
        [job.id, "install"],
    ]);
    expect(behind({ source: WINDOWS_APPS, id: job.id })).toEqual({ source: WINDOWS_APPS, id: "job-7" });
    expect(behind({ source: WINDOWS_APPS, id: "job-8" })).toEqual({ source: WINDOWS_APPS, id: "job-8" });
    expect(jobs(sourceJob({ phase: "done" }))).toMatchObject([{ id: job.id, phase: "done" }]);
    // Once its source forgets it, so does the daemon.
    expect(jobs()).toEqual([]);
});

test("one that ends once its installer's window was open says so, and one that never got that far says why", async () => {
    const error = "the installer exited with status 66 and left no Start-menu shortcut";
    const cancelled = world();
    await cancelled.install({ path: SETUP, place: "sandbox" }, undefined);
    cancelled.jobs(sourceJob());
    expect(cancelled.jobs(sourceJob({ phase: "failed", window: undefined, error }))).toMatchObject([{ phase: "failed", error: "Its installer was closed before it had installed the app." }]);
    const early = world();
    await early.install({ path: SETUP, place: "sandbox" }, undefined);
    expect(early.jobs(sourceJob({ phase: "failed", window: undefined, error: "creating the Wine prefix failed" }))).toMatchObject([{ error: "creating the Wine prefix failed" }]);
});

test("a job whose source lost sight of it for a moment stays as it was", async () => {
    const { install, jobs } = world();
    const { id } = await install({ path: SETUP, place: "sandbox" }, undefined);
    expect(jobs()).toMatchObject([{ id, phase: "waiting" }]);
});

test("what the source refuses at once is the press's own answer, and leaves no job", async () => {
    const { install, jobs } = world({
        installFile: async () => {
            throw new AppRefusal("refused", "It is a DOS program.");
        },
    });
    await expect(install({ path: SETUP, place: "sandbox" }, undefined)).rejects.toThrow("It is a DOS program.");
    expect(jobs()).toEqual([]);
});

test("a file on the PC is copied in first, and its copy goes when the install is over", async () => {
    const { install, jobs, calls, holds } = world({ files: ON_THE_PC });
    const { id } = await install({ path: "pc:1/ToolSetup.exe", place: "sandbox" }, undefined);
    await waitFor(() => expect(calls).toEqual(["install .intentic/records/artifacts/installers/1/ToolSetup.exe"]));
    expect(jobs(sourceJob())).toMatchObject([{ id, file: "pc:1/ToolSetup.exe" }]);
    expect(calls).toHaveLength(1);
    jobs(sourceJob({ phase: "done" }));
    expect(calls).toContain("copy gone");
    await waitFor(() => expect(holds).toEqual([]));
});

test("what has to be added first is added only when that was agreed to", async () => {
    let added = (): void => undefined;
    const { install, jobs, calls, holds } = world({
        support: {
            needed: async () => NEEDS,
            add: async ({ say, askedBy }) => {
                say({ phase: "setup", detail: `for ${String(askedBy)}` });
                await new Promise<void>((resolve) => (added = resolve));
            },
        },
    });
    await expect(install({ path: SETUP, place: "sandbox" }, undefined)).rejects.toThrow("did not ask to add it");
    const { id } = await install({ path: SETUP, place: "sandbox", support: true }, "ada@example.com");
    await waitFor(() => expect(jobs()).toMatchObject([{ id, phase: "setup", detail: "for ada@example.com" }]));
    // A restart waits for it.
    expect(holds).toEqual(["Installing Tool"]);
    expect(calls).toEqual([]);
    added();
    await waitFor(() => expect(jobs(sourceJob())).toMatchObject([{ id, phase: "waiting", window: "0x2a" }]));
});

test("an install stopped before its source has it never reaches it, and one stopped after is stopped there", async () => {
    const sent: AbortSignal[] = [];
    const early = world({
        support: {
            needed: async () => NEEDS,
            add: async ({ signal }) => {
                sent.push(signal);
                await new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("stopped"))));
            },
        },
    });
    const first = await early.install({ path: SETUP, place: "sandbox", support: true }, undefined);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(await early.cancel({ source: first.source, id: first.id })).toBe(true);
    expect(early.jobs()).toEqual([]);
    await waitFor(() => expect(early.holds).toEqual([]));
    expect(early.calls).toEqual([]);

    const late = world();
    const second = await late.install({ path: SETUP, place: "sandbox" }, undefined);
    expect(await late.cancel({ source: second.source, id: second.id })).toBe(true);
    expect(late.calls).toEqual([`install ${SETUP}`, "cancel job-7"]);
    expect(await late.cancel({ source: WINDOWS_APPS, id: "job-9" })).toBe(false);
});

test("one that waits for a restart goes on after it, on its own", async () => {
    const before = world({
        support: {
            needed: async () => ({ ...NEEDS, restarts: true }),
            add: async () => {
                throw new AfterRestart(true);
            },
        },
    });
    const { id } = await before.install({ path: SETUP, place: "sandbox", support: true }, undefined);
    await waitFor(() => expect(before.jobs()).toMatchObject([{ id, phase: "setup", detail: "Goes on after this sandbox restarts, at the next quiet moment" }]));
    // Nothing of it holds up the restart it waits for.
    expect(before.holds).toEqual([]);
    expect(before.waiting()).toMatchObject([{ path: SETUP, place: "sandbox" }]);

    const after = world({ waiting: before.waiting() });
    await after.resume();
    expect(after.waiting()).toEqual([]);
    await waitFor(() => expect(after.calls).toEqual([`install ${SETUP}`]));
    expect(after.jobs(sourceJob())).toMatchObject([{ file: SETUP, phase: "waiting", window: "0x2a" }]);

    const without = world({ waiting: before.waiting(), support: { ready: async () => false } });
    await without.resume();
    await waitFor(() => expect(without.jobs()).toMatchObject([{ phase: "failed", error: expect.stringContaining("without Windows support") }]));
});

test("one stopped while it waits for the restart does not go on after it", async () => {
    const { install, cancel, waiting, jobs } = world({
        support: {
            needed: async () => NEEDS,
            add: async () => {
                throw new AfterRestart(false);
            },
        },
    });
    const { id, source } = await install({ path: SETUP, place: "sandbox", support: true }, undefined);
    await waitFor(() => expect(waiting()).toHaveLength(1));
    await cancel({ id, source });
    expect(waiting()).toEqual([]);
    expect(jobs()).toEqual([]);
});

test("a computer is sent it as it is, says how far that is, and needs nothing added here", async () => {
    let installing: FileInstalling | undefined;
    let sent = (): void => undefined;
    const { install, jobs } = world({
        support: { needed: async () => NEEDS },
        installFile: async (_input, told) => {
            installing = told;
            told.say({ phase: "download", progress: { done: 1, total: 5 }, detail: "Sending it to rog" });
            await new Promise<void>((resolve) => (sent = resolve));
            return sourceJob({ place: "device:rog", window: "Its installer is open on this computer's screen" });
        },
    });
    const { id } = await install({ path: SETUP, place: "device:rog" }, undefined);
    await waitFor(() => expect(jobs()).toMatchObject([{ id, place: "device:rog", phase: "download", progress: { done: 1, total: 5 } }]));
    expect(installing).toMatchObject({ file: `/w/${SETUP}`, name: "Tool" });
    sent();
    await waitFor(() => expect(jobs(sourceJob())).toMatchObject([{ id, phase: "waiting" }]));
    expect(jobs(sourceJob())[0]).not.toHaveProperty("progress", { done: 1, total: 5 });
});
