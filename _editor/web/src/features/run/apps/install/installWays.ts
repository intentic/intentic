import {
    type AppFile,
    type AppFit,
    type AppJob,
    type AppPlaceInfo,
    type AppsState,
    type InstalledApp,
    SANDBOX_PLACE,
} from "@intentic/sandbox-contract/schemas/native-apps";
import { fileType } from "../../../../models/install/installers";

/* THE WAYS AN APP SOMEBODY HAS THE INSTALLER OF CAN COME TO BE HERE (2026-12-31), best first: the one they have already, its
   version for this system from the catalog, the file on a computer it was made for, the file here. Pure, so what is offered
   first for whom is a test. */

export type InstallWay =
    | { readonly kind: "have"; readonly app: InstalledApp }
    | { readonly kind: "catalog"; readonly fit: AppFit }
    // Into the sandbox, with what that adds to it first.
    | { readonly kind: "here"; readonly support: AppFile[`support`] }
    // On one of the reader's computers.
    | { readonly kind: "computer"; readonly place: AppPlaceInfo };

export const wayKey = (way: InstallWay): string => (way.kind === `computer` ? way.place.place : way.kind);

const takenHere = ({ sources }: AppsState, type: string): boolean => sources.some(({ files }) => files.includes(type));

/** The ways, the first of them the one to offer. `onWindows`: the reader sits at a Windows computer now. */
export const installWays = (state: AppsState, file: AppFile, onWindows: boolean): readonly InstallWay[] => {
    const type = fileType(file.file);
    const mine = file.problem === undefined;
    const computers = state.places.filter(({ block, files }) => mine && block === undefined && files?.includes(type) === true).map((place): InstallWay => ({ kind: `computer`, place }));
    const here: InstallWay[] = mine && (file.support !== undefined || takenHere(state, type)) ? [{ kind: `here`, support: file.support }] : [];
    // A package for this very system is what the reader asked for: the catalog's is no better, and over one that is here it
    // is an update.
    if (here.length > 0 && file.build === `linux`) {
        return [...here, ...computers];
    }
    const listed = <T extends { readonly listing?: string | undefined; readonly place: string }>(entry: T): boolean =>
        file.listing !== undefined && entry.listing === file.listing && entry.place === SANDBOX_PLACE;
    const have = state.installed.find(listed);
    const fits = state.fits.filter((fit) => listed(fit) && fit.verdict !== `blocked`);
    const fit = fits.find(({ build }) => build === `linux`) ?? fits.find(({ recommended }) => recommended) ?? fits[0];
    const known: InstallWay[] = have !== undefined ? [{ kind: `have`, app: have }] : fit === undefined ? [] : [{ kind: `catalog`, fit }];
    if (onWindows && computers.length > 0) {
        return [...computers, ...known, ...here];
    }
    // A sandbox that would grow by gigabytes for it comes after a computer that needs nothing.
    return [...known, ...(file.support === undefined ? [...here, ...computers] : [...computers, ...here])];
};

/** The newest install of this file. */
export const jobFor = (state: AppsState, path: string): AppJob | undefined =>
    state.jobs.filter((job) => job.file === path).toSorted((left, right) => right.startedAt.localeCompare(left.startedAt))[0];

const plain = (name: string): string => name.toLocaleLowerCase().replaceAll(/[^\p{L}\p{N}]/gu, ``);

/** The app an install left: by the key its source gave, else what is there of that listing, else by its name. */
export const appOf = (state: AppsState, job: AppJob): InstalledApp | undefined => {
    const there = state.installed.filter(({ place }) => place === job.place);
    return (
        there.find(({ key }) => key === job.key) ??
        there.find(({ listing }) => listing !== undefined && listing === job.listing) ??
        there.find(({ name }) => plain(name) === plain(job.name))
    );
};
