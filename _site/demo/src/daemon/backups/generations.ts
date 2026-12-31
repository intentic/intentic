import type { BackupGeneration, BackupHolds, DeviceBackups } from "@intentic/sandbox-contract/schemas/device-backups";
import { demoState } from "../../states";

// WHAT A COMPUTER WRITES DOWN OF THE BACKUPS IT KEEPS (schemas/device-backups.ts `DeviceBackupsSchema`), for the Backups
// section of its page: a week of days and up to a month of weeks of each sandbox, a part read back and a sample restored
// four days ago, and a copy on another drive. `?backups=` is any of the ways that goes wrong. What the page then does
// (a place set, a copy taken, a look, a yes) is kept here and read back by the next listing.

const asked = demoState(`backups`);

/** Whether the computers' agents keep several; `older` is one from before that. */
export const demoGenerations = asked !== `older`;
/** `none`: nothing was ever backed up. */
export const demoNoBackups = asked === `none`;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const GIB = 1024 ** 3;

// Days before the newest that a full repository still holds one of: a week of days, then a month of weeks.
const KEPT = [0, 1, 2, 3, 4, 5, 6, 11, 18] as const;

const files = new Map([
    [`sandbox`, 41_236],
    [`billing-api`, 8_914],
    [`ci-runner-1`, 12_040],
    [`staging-api`, 9_377],
]);

const idOf = (slug: string, index: number, place: string): string => {
    let hash = 2_166_136_261;
    for (const char of `${slug}/${place}/${String(index)}`) {
        hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 16_777_619);
    }
    return (hash >>> 0).toString(16).padStart(8, `0`);
};

// Taken as the machine is written down: the newest where the sandbox's row has it, the older ones at the same hour.
const generationsFrom = (slug: string, newest: number, bytes: number, place: string): BackupGeneration[] =>
    KEPT.map((days, index) => ({
        id: idOf(slug, index, place),
        at: newest - days * DAY - (index % 3) * 60_000,
        reason: `daily`,
        bytes: Math.round(bytes * (1 - days * 0.008)),
        files: Math.round((files.get(slug) ?? 6_200) * (1 - days * 0.006)),
    }));

interface Place {
    /** Null once its owner said they want none. */
    readonly place: string | null;
}
const places = new Map<string, Place>(
    asked === `asked` || asked === `none`
        ? []
        : [
              [`ada-pc`, { place: `E:\\intentic-backups` }],
              [`build-box`, { place: `/mnt/nas/intentic-backups` }],
          ],
);
const copied = new Map<string, number>();
const accepted = new Set<string>();
const looked = new Map<string, number>();

export const setDemoPlace = (card: string, place: string): string | null => {
    const kept = place === `` ? null : place;
    places.set(card, { place: kept });
    return kept;
};
export const copyDemoOutside = (slug: string, at: number): void => void copied.set(slug, at);
export const acceptDemoBackup = (slug: string): void => void accepted.add(slug);
export const lookAtDemoBackup = (slug: string, at: number): void => void looked.set(slug, at);

const outsideOf = (card: string, slug: string, bytes: number, now: number): Pick<DeviceBackups, `outside`> => {
    const at = places.get(card);
    if (at === undefined) {
        return {};
    }
    if (at.place === null) {
        return { outside: { place: null } };
    }
    const newest = copied.get(slug) ?? now - (asked === `late` ? 12 * DAY : 9 * HOUR);
    const said = asked === `late` && !copied.has(slug) ? { said: `${at.place} is not there: is the drive plugged in?`, triedAt: now - 9 * HOUR } : {};
    return { outside: { place: at.place, at: newest, repo: at.place, generations: generationsFrom(slug, newest, bytes, `outside`).slice(0, 7), ...said } };
};

/** One sandbox's `backups` as its computer lists it, by its newest one there. */
export const demoBackupsOf = (card: string, slug: string, newest: { readonly at: number; readonly bytes: number } | undefined, now: number): DeviceBackups => {
    if (newest === undefined) {
        return places.get(card)?.place === null ? { outside: { place: null } } : {};
    }
    const doubted = asked === `doubted` && slug === `sandbox` && !accepted.has(slug);
    const damaged = asked === `damaged` && slug === `sandbox`;
    const at = looked.get(slug) ?? now - 4 * DAY;
    return {
        generations: generationsFrom(slug, newest.at, newest.bytes, `here`).map((generation, index) =>
            doubted && index === 0 ? { ...generation, bytes: Math.round(0.4 * GIB), files: 312, workFiles: 0, doubt: `no-workspace` } : generation,
        ),
        readAt: now - 20 * HOUR,
        check: damaged ? { at, result: `damaged`, part: 4, parts: 8, said: `Pack ID does not match` } : { at, result: `ok`, part: 4, parts: 8 },
        test: damaged ? { at, result: `failed`, files: 38, said: `2 of 40 files did not come back` } : { at, result: `ok`, files: 48, compared: 47, database: true },
        ...outsideOf(card, slug, newest.bytes, now),
    };
};

/** What one of them holds: the shop's own folders, conversations and all, but for the one without a workspace. */
export const demoHoldsOf = (generation: BackupGeneration): BackupHolds => {
    const empty = generation.doubt === `no-workspace`;
    const folders = empty ? [] : [`acme-shop`, `docs`, `infra`, `notes`, `payments`, `public`, `refs`, `scripts`];
    return { ...generation, folders, folderCount: folders.length, looseFiles: empty ? 0 : 3, conversations: true, definition: true, key: true };
};
