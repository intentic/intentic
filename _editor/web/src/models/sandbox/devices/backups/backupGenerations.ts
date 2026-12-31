import { type BackupTrouble, OUTSIDE_COPY_STALE_MS } from "@intentic/sandbox-contract/schemas/backup-trouble";
import { type BackupFrom, type BackupGeneration, type BackupHolds, type DeviceBackups, DOUBT_NO_WORKSPACE } from "@intentic/sandbox-contract/schemas/device-backups";
import { formatBinaryBytes, formatClock, formatCount, formatDateLong, formatDayHeading, formatList, timeAgo } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import type { BackupRow } from "./deviceBackups";

// SEVERAL BACKUPS OF EACH SANDBOX, LOOKED AFTER, AND A COPY OUTSIDE THE COMPUTER (2026-12-31), in the page's words. An agent
// with `backup-generations` writes on a sandbox's row what it keeps of it (`backups`, schemas/device-backups.ts): each
// generation with its time and size, the last part read back, the last sample restored, and the newest copy outside. This
// file says each of them once, for the Backups section, a sandbox's own backups and the attention rows. Pure
// (backupGenerations.test.ts); words built when read.

/** Where the computer's copy outside itself goes, as its sandboxes' rows say it. */
export type OutsideStanding =
    /** Nobody has said, nor that they want none. */
    | { readonly kind: `unsaid` }
    /** Its owner wants none. */
    | { readonly kind: `declined` }
    /** No place of its own, but a backup went onto a drive or its daily ones go elsewhere: `at` the oldest of the newest. */
    | { readonly kind: `byHand`; readonly at: number }
    /** `at` is the oldest of the sandboxes' newest copies there, undefined while none has arrived; `late` names the ones over a week old or missing, `all` where every one is. */
    | { readonly kind: `set`; readonly place: string; readonly at: number | undefined; readonly late: readonly string[]; readonly all: boolean; readonly said: string | undefined };

const oldestOf = (ats: readonly (number | undefined)[]): number | undefined => {
    const known = ats.filter((at) => at !== undefined);
    return known.length === 0 ? undefined : Math.min(...known);
};

/** The computer's place outside itself, read off the sandboxes it lists: one place for them all. */
export const outsideStanding = (rows: readonly BackupRow[], now: number): OutsideStanding => {
    const copies = rows.flatMap((row) => (row.backups?.outside === undefined ? [] : [{ name: row.name, copy: row.backups.outside }]));
    if (copies.some(({ copy }) => copy.place === null)) {
        return { kind: `declined` };
    }
    const place = copies.find(({ copy }) => typeof copy.place === `string`)?.copy.place ?? undefined;
    const at = oldestOf(copies.map(({ copy }) => copy.at));
    if (place === undefined) {
        return at === undefined ? { kind: `unsaid` } : { kind: `byHand`, at };
    }
    const late = copies.filter(({ copy }) => copy.at === undefined || now - copy.at >= OUTSIDE_COPY_STALE_MS);
    return { kind: `set`, place, at, late: late.map(({ name }) => name), all: late.length === copies.length, said: copies.find(({ copy }) => copy.said !== undefined)?.copy.said };
};

/** The outside copy as its row says it. */
export const outsideWords = (outside: OutsideStanding, now: number): string => {
    switch (outside.kind) {
        case `unsaid`:
            return t(`sandbox.deviceBackups.outside.none`);
        case `declined`:
            return t(`sandbox.deviceBackups.outside.declined`);
        case `byHand`:
            return t(`sandbox.deviceBackups.outside.byHand`, { ago: timeAgo(outside.at, { now, days: true }) });
        case `set`:
            return outside.at === undefined ? t(`sandbox.deviceBackups.outside.nothingYet`) : t(`sandbox.deviceBackups.outside.newest`, { ago: timeAgo(outside.at, { now, days: true }) });
    }
};

/** Whether anything in the place is worth a look: a copy over a week old, or a try that did not go. */
export const outsideLate = (outside: OutsideStanding): boolean => outside.kind === `set` && (outside.late.length > 0 || outside.said !== undefined);

// ---- One generation ----

/** A generation by when it was taken: "Today, 03:12", "Monday, December 21, 03:14". */
export const generationTitle = (generation: BackupGeneration, now: number): string => `${formatDayHeading(generation.at, now)}, ${formatClock(generation.at)}`;

/** The same moment inside a sentence, the day written out. */
export const generationMoment = (generation: BackupGeneration): string => `${formatDateLong(generation.at)}, ${formatClock(generation.at)}`;

/** What it holds in numbers: its files and their size, as far as it was measured. */
export const generationSize = (generation: Pick<BackupGeneration, `files` | `bytes`>): string | undefined => {
    const files = generation.files === undefined ? undefined : t(`sandbox.deviceBackups.held.files`, { count: formatCount(generation.files) }, generation.files);
    const said = [files, generation.bytes === undefined ? undefined : formatBinaryBytes(generation.bytes)].filter((each) => each !== undefined);
    return said.length === 0 ? undefined : said.join(` · `);
};

/** Why one is doubted, in a few words beside it; undefined for a good one, and a doubt this build has no words for as one. */
export const doubtWords = (doubt: string | undefined): string | undefined => {
    switch (doubt) {
        case undefined:
            return undefined;
        case DOUBT_NO_WORKSPACE:
            return t(`sandbox.deviceBackups.doubt.noWorkspace`);
        case `partial`:
            return t(`sandbox.deviceBackups.doubt.partial`);
        default:
            return t(`sandbox.deviceBackups.doubt.smaller`);
    }
};

/** How many backups a row keeps on its computer; undefined where it did not say or keeps none. */
export const keptCount = (backups: DeviceBackups | undefined): number | undefined => {
    const count = backups?.generations?.length ?? 0;
    return count === 0 ? undefined : count;
};

/** The generations a sandbox has in each place, newest first; a place with none is left out. */
export const generationPlaces = (backups: DeviceBackups | undefined): readonly { readonly from: BackupFrom; readonly generations: readonly BackupGeneration[] }[] =>
    [
        { from: `here` as const, generations: backups?.generations ?? [] },
        { from: `outside` as const, generations: backups?.outside?.generations ?? [] },
    ].filter((place) => place.generations.length > 0);

// ---- The looks at them ----

/** One look as a line: when, what came of it, and whether that is bad. */
export interface LookWords {
    readonly text: string;
    readonly tone: `default` | `success` | `danger`;
}

const partWords = (check: { readonly part?: number | undefined; readonly parts?: number | undefined }): string =>
    check.part === undefined || check.parts === undefined ? `` : t(`sandbox.deviceBackups.look.part`, { part: check.part, parts: check.parts });

/** The last weekly read-back. */
export const checkWords = (backups: DeviceBackups | undefined, now: number): LookWords => {
    const check = [backups?.check, backups?.outsideCheck].filter((each) => each !== undefined).toSorted((a, b) => Number(b.result === `damaged`) - Number(a.result === `damaged`) || b.at - a.at)[0];
    if (check === undefined) {
        return { text: t(`sandbox.deviceBackups.look.neverChecked`), tone: `default` };
    }
    const ago = timeAgo(check.at, { now, days: true });
    if (check.result === `damaged`) {
        return { text: t(`sandbox.deviceBackups.look.damaged`, { ago, why: check.said ?? `` }), tone: `danger` };
    }
    const part = partWords(check);
    return { text: part === `` ? t(`sandbox.deviceBackups.look.whole`, { ago }) : t(`sandbox.deviceBackups.look.wholePart`, { ago, part }), tone: `success` };
};

/** The last weekly restore of a sample. */
export const testWords = (backups: DeviceBackups | undefined, now: number): LookWords => {
    const test = backups?.test;
    if (test === undefined) {
        return { text: t(`sandbox.deviceBackups.look.neverTried`), tone: `default` };
    }
    const ago = timeAgo(test.at, { now, days: true });
    if (test.result === `failed`) {
        return { text: t(`sandbox.deviceBackups.look.failed`, { ago, why: test.said ?? `` }), tone: `danger` };
    }
    const files = t(`sandbox.deviceBackups.held.files`, { count: formatCount(test.files ?? 0) }, test.files ?? 0);
    return {
        text: test.database === true ? t(`sandbox.deviceBackups.look.restoredWithDatabase`, { ago, files }) : t(`sandbox.deviceBackups.look.restored`, { ago, files }),
        tone: `success`,
    };
};

/** What is wrong with a sandbox's backups on `device`, as one sentence. */
export const troubleWords = (trouble: BackupTrouble, device: string, now: number): string => {
    const words = { device, ago: timeAgo(trouble.since, { now, days: true }), date: formatDateLong(trouble.since) };
    switch (trouble.kind) {
        case `outsideNone`:
            return t(`sandbox.deviceBackups.trouble.outsideNone`, words);
        case `outsideOld`:
            return t(`sandbox.deviceBackups.trouble.outsideOld`, words);
        case `old`:
            return t(`sandbox.deviceBackups.trouble.old`, words);
        case `doubted`:
            return trouble.doubt === DOUBT_NO_WORKSPACE
                ? t(`sandbox.deviceBackups.trouble.noWorkspace`, words)
                : trouble.doubt === `partial`
                  ? t(`sandbox.deviceBackups.trouble.partial`, words)
                  : t(`sandbox.deviceBackups.trouble.smaller`, words);
        case `restoreFailed`:
            return t(`sandbox.deviceBackups.trouble.restoreFailed`, words);
        case `damaged`:
            return trouble.outside === true ? t(`sandbox.deviceBackups.trouble.damagedOutside`, words) : t(`sandbox.deviceBackups.trouble.damaged`, words);
    }
};

/** What a sandbox's own row says is wrong: its own trouble, but the missing or late outside copy only once, on the computer's row. */
export const rowTrouble = (row: BackupRow): BackupTrouble | undefined =>
    row.trouble?.kind === `outsideNone` || row.trouble?.kind === `outsideOld` ? undefined : row.trouble;

// ---- What one holds ----

/** The folders at the top of its workspace, as many as fit a line, then how many more. */
export const folderWords = (holds: BackupHolds): string => {
    if (holds.folderCount === 0) {
        return holds.looseFiles === 0 ? t(`sandbox.deviceBackups.held.nothing`) : t(`sandbox.deviceBackups.held.loose`, { count: formatCount(holds.looseFiles) }, holds.looseFiles);
    }
    const shown = holds.folders.slice(0, 6);
    const more = holds.folderCount - shown.length;
    return more <= 0 ? formatList(shown) : t(`sandbox.deviceBackups.held.foldersMore`, { folders: shown.join(`, `), count: formatCount(more) }, more);
};
