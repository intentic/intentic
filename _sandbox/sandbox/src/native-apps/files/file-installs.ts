import { randomUUID } from "node:crypto";
import { errorMessage } from "@intentic/base/errors";
import type { AppFile, AppInstallFile, AppJob, AppJobInput, AppPlace, AppsState } from "@intentic/sandbox-contract/schemas/native-apps";
import { SANDBOX_PLACE } from "@intentic/sandbox-contract/schemas/native-apps";
import { opt } from "../../opt.js";
import type { NativeApps } from "../native-apps.js";
import { AppRefusal } from "../source.js";
import type { FoundInstaller, InWorkspace } from "./find-installer.js";
import { buildOf, type DescribedInstaller, fileType } from "./installer-facts.js";
import { AfterRestart, WINDOWS_APPS, type WindowsSupport } from "./windows-support.js";

/* AN INSTALL FROM A FILE, FROM THE PRESS TO ITS END, AS ONE JOB (2026-12-31). The source that runs the installer knows it from
   the moment it runs it, and much may come before: the file copied in from the PC's Downloads, Windows support added to the
   sandbox, a hundred megabytes sent to a computer. So the daemon holds the job from the press on, under an id that stays, says
   where it is until the source has it, and from then on draws the source's own job in its place. Every one of them names its
   file (`file`), which is how the sheet a file opens finds the install already under way on it, from any page or device.

   Kept in memory, as the sources keep theirs: an install does not outlive the daemon it runs in. The one that does is waiting
   for the restart that brings Windows support, and is written down for the daemon after it. */

/** An install that goes on after the restart it waits for. */
export interface WaitingInstall {
    readonly path: string;
    readonly place: AppPlace;
    readonly at: number;
}

export interface FileInstallsDeps {
    readonly apps: Pick<NativeApps, "source" | "sourceOfFile">;
    readonly find: (path: string) => Promise<FoundInstaller | undefined>;
    readonly describe: (found: FoundInstaller) => Promise<DescribedInstaller>;
    readonly bringIn: (found: FoundInstaller) => Promise<InWorkspace>;
    readonly support: WindowsSupport;
    readonly waiting: {
        readonly list: () => Promise<readonly WaitingInstall[]>;
        readonly change: (next: (held: readonly WaitingInstall[]) => readonly WaitingInstall[]) => Promise<unknown>;
    };
    readonly publish: () => void;
    // Counts an install the daemon itself works on as work under way, so a restart waits for it; answers the release.
    readonly hold: (label: string) => () => void;
}

export interface FileInstalls {
    /** What the file is, for the sheet it opens. */
    readonly read: (path: string) => Promise<AppFile>;
    /** Installs it, or answers the install already under way on it there. `askedBy`: who pressed, by their email. */
    readonly install: (input: AppInstallFile, askedBy: string | undefined) => Promise<AppJob>;
    /** The read with each install from a file as its one job. */
    readonly over: (state: AppsState) => AppsState;
    /** The source's own job behind one of these; the same input for any other, undefined for one no source has yet. */
    readonly behind: (input: AppJobInput) => AppJobInput | undefined;
    /** Stops one of these; false for a job that is none. */
    readonly cancel: (input: AppJobInput) => Promise<boolean>;
    /** Goes on with what waited for the restart that is just over. */
    readonly resume: () => Promise<void>;
}

const ENDED: ReadonlySet<AppJob["phase"]> = new Set(["done", "failed", "cancelled"]);
// How long one that failed before a source had it stays, for its reason to be read.
const FAILED_KEPT_MS = 30 * 60_000;
// A source that lost a job without saying how it ended (its backend started again) is given this long to have it back.
const LOST_AFTER_MS = 2 * 60_000;
// A restart nobody took: past this it is not what somebody is still waiting for.
const WAITS_AT_MOST_MS = 7 * 24 * 60 * 60_000;

// One that ends after its window was open was cancelled in it, or gave up in it, which that window said: the source knows an
// exit code ("exited with status 66 and left no Start-menu shortcut"), which it keeps in its log for a Fix.
const CLOSED = "Its installer was closed before it had installed the app.";

interface Held {
    readonly path: string;
    readonly place: AppPlace;
    readonly stop: AbortController;
    job: AppJob;
    behind?: AppJobInput;
    lostAt?: number;
    // Its installer's own window was open here for somebody to answer.
    asked?: true;
    stopped?: true;
    clean?: (() => Promise<void>) | undefined;
}

const stamp = (): string => new Date().toISOString();

export const createFileInstalls = (deps: FileInstallsDeps): FileInstalls => {
    const { apps, support } = deps;
    const installs = new Map<string, Held>();

    const move = (held: Held, step: Partial<AppJob>): void => {
        held.job = { ...held.job, ...step, updatedAt: stamp() };
        deps.publish();
    };
    const cleaned = (held: Held): void => {
        const { clean } = held;
        held.clean = undefined;
        // a copy left behind is swept with the other artifacts
        void clean?.().catch(() => undefined);
    };
    const drop = (held: Held): void => {
        installs.delete(held.job.id);
        cleaned(held);
    };

    const found = async (path: string): Promise<{ readonly found: FoundInstaller; readonly app: DescribedInstaller }> => {
        const lies = await deps.find(path);
        if (lies === undefined) {
            throw new AppRefusal("unknown", "This file is no longer there.");
        }
        if (buildOf(lies.name) === undefined) {
            throw new AppRefusal("invalid", `${lies.name} is not an installer.`);
        }
        return { found: lies, app: await deps.describe(lies) };
    };

    // From where the daemon has the file to where a source has the job.
    const handOver = async (held: Held, file: FoundInstaller, app: DescribedInstaller): Promise<void> => {
        const here = held.place === SANDBOX_PLACE;
        const at = here ? await deps.bringIn(file) : undefined;
        held.clean = at?.done;
        held.stop.signal.throwIfAborted();
        const source = await apps.sourceOfFile(file.name, held.place);
        if (source.installFile === undefined) {
            throw new AppRefusal("invalid", `${source.label} does not install from a file.`);
        }
        const job = await source.installFile(
            { place: held.place, path: at?.path ?? held.path },
            { file: file.file, name: app.name, listing: app.listing, signal: held.stop.signal, say: (step) => move(held, { progress: undefined, detail: undefined, ...step }) },
        );
        held.behind = { source: source.id, id: job.id };
        if (held.stop.signal.aborted) {
            await source.cancel(held.behind);
            return;
        }
        held.job = drawn(held, job);
    };

    // The source's job as this install's: its id and its start, and the file's name and picture where the catalog has none. What
    // the source says of it says the same name, not the one it made of the file's ("7z2409-x64-2's installer is waiting").
    const drawn = ({ job: mine, path, asked }: Held, job: AppJob): AppJob => ({
        ...job,
        ...(asked === true && job.phase === "failed" ? { error: CLOSED } : {}),
        id: mine.id,
        startedAt: mine.startedAt,
        file: path,
        ...(job.listing === undefined ? { name: mine.name, mark: mine.mark, ...opt("detail", job.detail?.replaceAll(job.name, mine.name)) } : {}),
    });

    const failed = (held: Held, error: unknown): void => {
        cleaned(held);
        move(held, { phase: "failed", progress: undefined, detail: undefined, error: errorMessage(error).slice(0, 500) });
    };

    const begin = (path: string, place: AppPlace, source: string, app: DescribedInstaller, step: Pick<AppJob, "phase" | "detail">): Held => {
        const now = stamp();
        const job: AppJob = {
            id: `file-${randomUUID()}`,
            op: "install",
            place,
            source,
            ...opt("listing", app.listing),
            name: app.name,
            mark: app.mark,
            ...step,
            fixable: false,
            file: path,
            startedAt: now,
            updatedAt: now,
        };
        const held: Held = { path, place, stop: new AbortController(), job };
        installs.set(job.id, held);
        return held;
    };

    // Works on it after the press was answered, and says how that went on the job itself.
    const inBackground = async (held: Held, work: () => Promise<void>): Promise<void> => {
        let release = deps.hold(`Installing ${held.job.name}`);
        try {
            await work();
        } catch (error) {
            if (held.stop.signal.aborted) {
                drop(held);
            } else if (error instanceof AfterRestart) {
                release();
                release = () => undefined;
                await deps.waiting.change((others) => [...others.filter(({ path }) => path !== held.path), { path: held.path, place: held.place, at: Date.now() }]);
                // "waiting" is for an installer's own question: nobody has one to answer here
                move(held, {
                    phase: "setup",
                    progress: undefined,
                    detail: error.byItself ? "Goes on after this sandbox restarts, at the next quiet moment" : "Goes on after this sandbox is rebuilt on its Environment page",
                });
            } else {
                failed(held, error);
            }
        } finally {
            release();
            deps.publish();
        }
    };

    const under = (path: string, place: AppPlace): Held | undefined => [...installs.values()].find((held) => held.path === path && held.place === place && !ENDED.has(held.job.phase));

    const forget = (path: string): Promise<unknown> => deps.waiting.change((held) => held.filter((one) => one.path !== path));

    // How one stands in a read: its source's job, or what the daemon last knew; undefined once it is over and forgotten.
    const standing = (held: Held, state: AppsState): AppJob | undefined => {
        const { behind } = held;
        const job = behind && state.jobs.find((one) => one.source === behind.source && one.id === behind.id);
        if (job !== undefined) {
            if (job.phase === "waiting" && held.place === SANDBOX_PLACE) {
                held.asked = true;
            }
            held.job = drawn(held, job);
            delete held.lostAt;
        } else if (behind !== undefined) {
            held.lostAt ??= Date.now();
            if (held.stopped === true || ENDED.has(held.job.phase) || Date.now() - held.lostAt > LOST_AFTER_MS) {
                return undefined;
            }
        } else if (ENDED.has(held.job.phase) && Date.now() - Date.parse(held.job.updatedAt) > FAILED_KEPT_MS) {
            return undefined;
        }
        return held.job;
    };

    return {
        read: async (path) => {
            const { found: file, app } = await found(path);
            const lacks = app.problem === undefined ? await support.needed(fileType(file.name)) : undefined;
            const { name, size, from } = file;
            return { file: name, size, ...app, build: buildOf(name) ?? "linux", ...opt("from", from), ...opt("support", lacks) };
        },
        install: async ({ path, place, support: agreed }, askedBy) => {
            const already = under(path, place);
            if (already !== undefined) {
                return already.job;
            }
            const { found: file, app } = await found(path);
            if (app.problem !== undefined) {
                throw new AppRefusal("invalid", app.problem);
            }
            const lacks = place === SANDBOX_PLACE ? await support.needed(fileType(file.name)) : undefined;
            if (lacks !== undefined && agreed !== true) {
                throw new AppRefusal("refused", "This sandbox does not have Windows support yet, and the install did not ask to add it.");
            }
            const source = lacks === undefined ? (await apps.sourceOfFile(file.name, place)).id : WINDOWS_APPS;
            const held = begin(path, place, source, app, { phase: "queued" });
            if (lacks === undefined && place === SANDBOX_PLACE && file.path !== undefined) {
                // Nothing comes before the source, so what it refuses is the press's own answer.
                try {
                    await handOver(held, file, app);
                } catch (error) {
                    drop(held);
                    throw error;
                }
                return held.job;
            }
            void inBackground(held, async () => {
                if (lacks !== undefined) {
                    await support.add({ say: (step) => move(held, { progress: undefined, detail: undefined, ...step }), signal: held.stop.signal, askedBy });
                }
                await handOver(held, file, app);
            });
            return held.job;
        },
        over: (state) => {
            const mine: AppJob[] = [];
            const theirs = new Set<string>();
            for (const held of installs.values()) {
                const job = standing(held, state);
                if (held.behind !== undefined) {
                    theirs.add(`${held.behind.source}/${held.behind.id}`);
                }
                if (job === undefined) {
                    drop(held);
                    continue;
                }
                if (ENDED.has(job.phase)) {
                    cleaned(held);
                }
                mine.push(job);
            }
            return mine.length === 0 && theirs.size === 0 ? state : { ...state, jobs: [...state.jobs.filter((job) => !theirs.has(`${job.source}/${job.id}`)), ...mine] };
        },
        behind: (input) => {
            const held = installs.get(input.id);
            return held === undefined ? input : held.behind;
        },
        cancel: async ({ id }) => {
            const held = installs.get(id);
            if (held === undefined) {
                return false;
            }
            if (held.behind !== undefined) {
                await (await apps.source(held.behind.source)).cancel(held.behind);
                held.stopped = true;
                return true;
            }
            held.stop.abort();
            await forget(held.path);
            drop(held);
            return true;
        },
        resume: async () => {
            const waited = await deps.waiting.list();
            if (waited.length === 0) {
                return;
            }
            await deps.waiting.change(() => []);
            for (const { path, place, at } of waited) {
                // one deleted since is nobody's install any more
                const again = Date.now() - at > WAITS_AT_MOST_MS ? undefined : await found(path).catch(() => undefined);
                if (again !== undefined) {
                    const held = begin(path, place, WINDOWS_APPS, again.app, { phase: "setup", detail: "Starting Windows support" });
                    deps.publish();
                    void inBackground(held, async () => {
                        if (!(await support.ready())) {
                            throw new AppRefusal("refused", "This sandbox started again without Windows support. Rebuild it on its Environment page, then install the file again.");
                        }
                        await handOver(held, again.found, again.app);
                    });
                }
            }
        },
    };
};
