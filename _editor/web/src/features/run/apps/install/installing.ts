import { errorMessage } from "@intentic/base/errors";
import { type AppJob, type AppsState, type InstalledApp, SANDBOX_PLACE } from "@intentic/sandbox-contract/schemas/native-apps";
import { computed, shallowReactive } from "vue";
import { activeSandboxId } from "../../../../app/storage/activeSandbox";
import { sandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import type { InstallAsk } from "../../../../models/install/installAsk";
import { jobLive } from "../nativeApps";
import { appOf, type InstallWay, jobFor } from "./installWays";

/* THE INSTALLS THIS WINDOW STARTED FROM A FILE, each until the reader knows how it ended (2026-12-31). The sandbox does the work
   and says how far it is; held here is which file each was, which way was picked and what was last heard, so the sheet can be put
   away while it goes on, and opened again on where it is. */

export interface Installing extends InstallAsk {
    /** The sandbox it was started on. */
    readonly at: string | undefined;
    /** What its app is called. */
    readonly app: string;
    readonly way: Exclude<InstallWay, { readonly kind: "have" }>;
    /** As last heard; undefined while the press is still being answered. */
    readonly job: AppJob | undefined;
    /** Why it was refused before there was a job. */
    readonly refused?: string | undefined;
    /** What it left, once it is done. */
    readonly landed?: InstalledApp | undefined;
    /** The sandbox listed its job once, so a list without it means it is over. */
    readonly listed?: true;
    /** The installer's own window was shown. */
    readonly shown?: true;
}

// this window's installs, by the file's path
const installs = shallowReactive(new Map<string, Installing>());

const mine = (): Installing[] => [...installs.values()].filter(({ at }) => at === activeSandboxId.value);

/** Whether any still needs following. */
export const isInstalling = computed(() => mine().length > 0);

export const installingAt = (path: string): Installing | undefined => mine().find((one) => one.path === path);

export const forgetInstall = (path: string): void => {
    installs.delete(path);
};

/** Its end as the reader is told it; undefined while it goes on. */
export const endOf = ({ job, refused }: Installing): "done" | "failed" | undefined =>
    refused !== undefined || job?.phase === `failed` ? `failed` : job?.phase === `done` ? `done` : undefined;

/** Its installer has a window of its own in the sandbox, for the reader to go through. */
export const hasWizard = ({ job }: Installing): boolean => job?.phase === `waiting` && job.place === SANDBOX_PLACE && job.window !== undefined;

/** One moved on by what the sandbox lists now; undefined where it is gone without a trace, as a stopped one is. Pure. */
export const heard = (one: Installing, state: AppsState): Installing | undefined => {
    const last = one.job;
    if (last === undefined) {
        return one;
    }
    const job = state.jobs.find(({ id, source }) => id === last.id && source === last.source);
    if (job !== undefined) {
        return job.phase === `cancelled` ? undefined : { ...one, job, listed: true, ...(job.phase === `done` ? { landed: appOf(state, job) } : {}) };
    }
    // This list may be from before it began; and an end once heard stays until the reader knows it.
    if (one.listed !== true || endOf(one) !== undefined) {
        return one;
    }
    const landed = appOf(state, last);
    return landed === undefined ? undefined : { ...one, landed, job: { ...last, phase: `done` } };
};

/** Moves every one on by `state`, telling `moved` of each change. */
export const hearInstalls = (state: AppsState, moved: (now: Installing, was: Installing) => void): void => {
    for (const was of mine()) {
        const now = heard(was, state);
        if (now === undefined) {
            installs.delete(was.path);
        } else if (now !== was) {
            installs.set(was.path, now);
            moved(now, was);
        }
    }
};

/** Takes up an install of this file begun elsewhere: another window, another device, before a reload. */
export const takeUpInstall = (ask: InstallAsk, state: AppsState): void => {
    const job = installingAt(ask.path) === undefined ? jobFor(state, ask.path) : undefined;
    const place = state.places.find((one) => one.place === job?.place);
    if (job !== undefined && place !== undefined && (jobLive(job) || job.phase === `failed`)) {
        const way: Installing[`way`] = place.place === SANDBOX_PLACE ? { kind: `here`, support: undefined } : { kind: `computer`, place };
        installs.set(ask.path, { ...ask, at: activeSandboxId.value, app: job.name, way, job, listed: true });
    }
};

export const markShown = (path: string): void => {
    const one = installs.get(path);
    if (one !== undefined) {
        installs.set(path, { ...one, shown: true });
    }
};

/** Starts it. Never throws: a refusal is on the `Installing`. */
export const startInstall = async (ask: InstallAsk, app: string, way: Installing[`way`]): Promise<void> => {
    const { path } = ask;
    const one: Installing = { ...ask, at: activeSandboxId.value, app, way, job: undefined };
    installs.set(path, one);
    // Another begun on this file since is that one's to say.
    const say = (more: Partial<Installing>): void => {
        if (installs.get(path) === one) {
            installs.set(path, { ...one, ...more });
        }
    };
    try {
        say({
            job:
                way.kind === `catalog`
                    ? await sandboxRpc.nativeApps.install({ listing: way.fit.listing, place: way.fit.place, source: way.fit.source, build: way.fit.build })
                    : await sandboxRpc.nativeApps.installFile({
                          path,
                          place: way.kind === `computer` ? way.place.place : SANDBOX_PLACE,
                          ...(way.kind === `here` && way.support !== undefined ? { support: true } : {}),
                      }),
        });
    } catch (error) {
        say({ refused: errorMessage(error) });
    }
};
