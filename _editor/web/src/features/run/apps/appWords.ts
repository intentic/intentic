import type { AppFact, AppFit, AppJob, AppLift, AppOpens, AppOs, AppPlaceBlock, AppPlaceInfo, AppsState, ArchiveProblem, InstalledApp } from "@intentic/sandbox-contract/schemas/native-apps";
import type { IconName } from "@intentic/ui";
import { formatBytes } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { SANDBOX } from "../runRows";
import { appPlaceOfLane } from "./nativeApps";

// THE WORDS THE APPS VIEW SAYS ABOUT PROGRAMS, each by its own literal key so the catalogs can see every one is used,
// and each glyph beside them from one table, so a tick in a dock's peek is the tick on an app's page.

export const osName = (os: AppOs): string => {
    switch (os) {
        case `linux`:
            return t(`run.apps.osLinux`);
        case `windows`:
            return t(`run.apps.osWindows`);
        case `macos`:
            return t(`run.apps.osMacos`);
    }
};

export const OS_GLYPHS = { linux: `linux`, windows: `windows`, macos: `apple` } as const satisfies Record<AppOs, IconName>;

// A lane's glyph: a box for the sandbox, which is told apart from a computer that runs Linux too, else the computer's OS,
// since that decides which builds run there; a plain computer where its OS was not read.
export const placeGlyph = (lane: string, state: AppsState | undefined): IconName => {
    if (lane === SANDBOX) {
        return `box`;
    }
    const info = state?.places.find((place) => place.place === appPlaceOfLane(lane));
    return info === undefined ? `desktop` : OS_GLYPHS[info.os];
};

export const placeName = (lane: string): string => (lane === SANDBOX ? t(`run.view.sandbox`) : lane);

// Why a computer takes no press now, in the words its lane already uses.
export const blockWords = (block: AppPlaceBlock): string => {
    switch (block) {
        case `offline`:
            return t(`run.view.offlineShort`);
        case `agentTooOld`:
            return t(`run.view.agentTooOldShort`);
        case `switchOff`:
            return t(`run.view.switchOffShort`);
    }
};

// How an installed app runs where it is: the words of the way it was installed, else its build's.
export const installedHow = (state: AppsState | undefined, app: InstalledApp): string =>
    state?.fits.find((fit) => fit.listing === app.listing && fit.place === app.place && fit.source === app.source && fit.build === app.build)?.how ??
    t(`run.apps.buildOf`, { os: osName(app.build) });

export const opensWords = (opens: AppOpens, place: AppPlaceInfo | undefined): string => {
    switch (opens) {
        case `browsers`:
            return t(`run.apps.opensBrowsers`);
        case `screen`:
            return t(`run.apps.opensScreen`);
        case `device`:
            return t(`run.apps.opensDevice`, { place: place?.label ?? `` });
    }
};

// What a job is doing now, in a few words: its own detail where the phase alone does not say.
export const jobWords = (job: AppJob): string => {
    switch (job.phase) {
        case `queued`:
            return t(`run.apps.phaseQueued`);
        case `download`: {
            const progress = job.progress;
            if (progress?.total === undefined) {
                return t(`run.apps.phaseDownload`);
            }
            return t(`run.apps.phaseDownloadOf`, { done: formatBytes(progress.done), total: formatBytes(progress.total) });
        }
        case `setup`:
            return job.detail ?? t(`run.apps.phaseSetup`);
        case `install`:
            return job.op === `remove` ? t(`run.apps.phaseRemove`) : (job.detail ?? t(`run.apps.phaseInstall`));
        case `waiting`:
            return t(`run.apps.phaseWaiting`);
        case `failed`:
            return job.error ?? t(`run.apps.phaseFailed`);
        case `done`:
        case `cancelled`:
            return ``;
    }
};

// A checked behaviour's glyph and ink: a tick, a cross, or a question for one nobody tried.
export const FACT_MARKS = {
    works: { icon: `check`, ink: `text-success` },
    broken: { icon: `times`, ink: `text-danger` },
    untested: { icon: `question-circle`, ink: `text-subtle` },
} as const satisfies Record<AppFact[`state`], { readonly icon: IconName; readonly ink: string }>;

// The press that lifts a block, named for what it brings: Windows support for a Windows build, else the capability.
export const liftLabel = (lift: AppLift, fit: AppFit): string => {
    if (lift.kind === `environment`) {
        return fit.build === `windows` ? t(`run.apps.liftWindows`) : t(`run.apps.liftEnvironment`);
    }
    switch (lift.what) {
        case `gpu`:
            return t(`run.apps.liftGpu`);
        case `kvm`:
            return t(`run.apps.liftKvm`);
        case `docker`:
            return t(`run.apps.liftDocker`);
    }
};

// Why Debian's list was not read.
export const archiveProblemWords = (problem: ArchiveProblem): string => {
    switch (problem) {
        case `offline`:
            return t(`run.apps.debianListOffline`);
        case `signature`:
            return t(`run.apps.debianListSignature`);
        case `unread`:
            return t(`run.apps.debianListUnread`);
    }
};
