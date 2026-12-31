import { copyFileSync, existsSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { IN_MEMORY, isSqliteRefusal } from "@intentic/base/sqlite";
import { errorMessage } from "@intentic/base/errors";
import { HISTORY_ROOT } from "@intentic/constants";
import { isConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { Logger } from "pino";
import { conversationsRoot } from "./conversation-units.js";
import {
    type ConversationsDb,
    conversationsDbPath,
    ConversationsDamagedError,
    ConversationsUpgradeError,
    damageIn,
    openCheckedConversationsDb,
    openConversationsDb,
} from "./conversations-db.js";
import { damagedAside, setAside, SIDECARS } from "./memory/kept-file.js";
import { type ManifestProblem, recordStandingProblem } from "./manifest/manifest-problems.js";

// How the daemon opens its conversation database at boot, where a file that is missing or damaged must never keep it
// from coming up: every conversation, and every door that reaches one, is behind this file. What it finds wrong it
// works around without deleting anything, logs, and reports to the owner as a problem with the whole file
// (manifest-problems.ts). The orphan sweep holds off for the boot after any of it (conversation-units.ts), since a
// database made again does not name the conversations whose directories are on the volume.
//
// The one failure it does not work around is a sound file this build could not upgrade (ConversationsUpgradeError):
// setting it aside would tell the owner a healthy database was damaged and run this build without it, when the fault is
// the build's. That boot fails instead (system/boot/boot-failure.ts): netd restarts it with backoff, the host reads
// why, and an update on probation is put back on the version before it, which reads the file as it was.
//
// ONLY DAMAGE SETS A FILE ASIDE. Until 2026-12-31 any failure to open did, a full disk's included: every conversation was
// renamed away and an empty list put in its place, which the next boot found sound. A disk that refuses says nothing of
// what is on it, so the file stays, this run keeps its rows in memory, and the next one reads it. What was renamed away
// before then is listed again (conversations-listed-again.ts).

// What opening found and did, when the file was not simply there and sound.
export type ConversationsDbRecovery =
    // Gone while conversation directories remained: an empty database was made in its place.
    | { readonly kind: "missing"; readonly directories: number }
    // It is broken, by its bytes or by the check: set aside, and what still read of it copied into a new file.
    | { readonly kind: "salvaged"; readonly aside: string; readonly reason: string; readonly conversations: number }
    // As above, with nothing that could be copied: set aside, and an empty database made in its place.
    | { readonly kind: "replaced"; readonly aside: string; readonly reason: string; readonly salvage: string }
    // The volume would not let the file be opened, copied or made: this run keeps its rows in memory, and a file that is
    // there is left as it is.
    | { readonly kind: "memory"; readonly reason: string };

export interface OpenedConversationsDb {
    readonly db: ConversationsDb;
    readonly recovery: ConversationsDbRecovery | undefined;
}

export interface BootOpen {
    readonly historyRoot: string;
    // Whether the previous run died without its exit hook (system/boot/boot-marker.ts), the one time damage is worth
    // looking for before anything reads the file; otherwise a damaged file is found by failing to open.
    readonly check: boolean;
    readonly logger: Pick<Logger, "error">;
    readonly now?: () => number;
}

// Directories on the volume a conversation owned, whatever the database says.
const directoriesOn = (historyRoot: string): number => {
    try {
        // allow(daemon-sync-io): boot opens the database before anything is served, and nothing can be until it is open.
        return readdirSync(conversationsRoot(historyRoot), { withFileTypes: true }).filter((entry) => entry.isDirectory() && isConversationId(entry.name)).length;
    } catch {
        // no directory there is exactly a volume with no conversations on it
        return 0;
    }
};

const removeScratch = (paths: readonly string[]): void => {
    for (const path of paths) {
        // allow(daemon-sync-io): as above, before anything is served.
        rmSync(path, { force: true });
    }
};

// What SQLite can copy of the database at `scratch` into a new file, answering why it could not: the file's damage, unless
// the disk is what stopped it, which throws.
const copyOut = (scratch: string, copy: string): string | undefined => {
    try {
        const source = new DatabaseSync(scratch);
        try {
            source.prepare("VACUUM INTO ?").run(copy);
        } finally {
            source.close();
        }
        const copied = new DatabaseSync(copy);
        try {
            const damage = damageIn(copied);
            return damage === undefined ? undefined : `the copy failed the integrity check too: ${damage}`;
        } finally {
            copied.close();
        }
    } catch (error) {
        if (isSqliteRefusal(error)) {
            throw error;
        }
        return errorMessage(error);
    }
};

// Copies what still reads of the damaged database at `path` into a new file at `copy`, answering why it could not. Worked
// on a scratch copy, so the damaged bytes stay exactly as they were found, and before they are set aside: a disk with no
// room for the copy throws, with the file where it was for a boot that has some. VACUUM INTO writes every table and index
// anew, which gets past damage outside them (a miscounted free list, pages nothing uses) but not a damaged table or index
// page, and the copy must pass the check before it takes the database's place.
const salvage = (path: string, copy: string): string | undefined => {
    const scratch = `${path}.salvaging`;
    const working = [scratch, ...SIDECARS.map((suffix) => `${scratch}${suffix}`)];
    removeScratch([...working, copy]);
    let failed: string | undefined;
    try {
        // allow(daemon-sync-io): as above, before anything is served.
        copyFileSync(path, scratch);
        // allow(daemon-sync-io): as above, before anything is served.
        if (existsSync(`${path}-wal`)) {
            // allow(daemon-sync-io): as above, before anything is served.
            copyFileSync(`${path}-wal`, `${scratch}-wal`);
        }
        failed = copyOut(scratch, copy);
        return failed;
    } catch (error) {
        failed = errorMessage(error);
        throw error;
    } finally {
        removeScratch(failed === undefined ? working : [...working, copy]);
    }
};

const conversationCount = (db: ConversationsDb): number => {
    // SAFETY: an aggregate with no GROUP BY answers exactly one row, its one column the integer the alias names.
    const row = db.db.prepare("SELECT count(*) AS count FROM conversation").get() as { count: number };
    return row.count;
};

// A file of no bytes is no database: what a crash between creating the file and its first write leaves, read as gone.
// allow(daemon-sync-io): as above, before anything is served.
const absent = (path: string): boolean => !existsSync(path) || statSync(path).size === 0;

const openOnDisk = (path: string, historyRoot: string, check: boolean, now: () => number): OpenedConversationsDb => {
    if (absent(path)) {
        const directories = directoriesOn(historyRoot);
        return { db: openConversationsDb(path), recovery: directories > 0 ? { kind: "missing", directories } : undefined };
    }
    let reason: string;
    try {
        return { db: openCheckedConversationsDb(path, check), recovery: undefined };
    } catch (error) {
        if (!(error instanceof ConversationsDamagedError)) {
            throw error;
        }
        reason = errorMessage(error);
    }
    const copy = `${path}.salvaged`;
    const failed = salvage(path, copy);
    const aside = damagedAside(path, now());
    setAside(path, aside);
    if (failed === undefined) {
        // allow(daemon-sync-io): as above, before anything is served.
        renameSync(copy, path);
    }
    const db = openConversationsDb(path);
    return {
        db,
        recovery: failed === undefined ? { kind: "salvaged", aside, reason, conversations: conversationCount(db) } : { kind: "replaced", aside, reason, salvage: failed },
    };
};

// How the owner is told, as the report names the file: by its path on the daemon's volume.
const volumePath = (path: string): string => `${HISTORY_ROOT}/${basename(path)}`;

const problemOf = (recovery: ConversationsDbRecovery): ManifestProblem => {
    switch (recovery.kind) {
        case "missing":
            return {
                kind: "unreadable",
                reason: "io",
                detail: `It was missing while ${String(recovery.directories)} conversations' folders were still on the volume, so an empty one was made.`,
                fix: "Their folders are kept as they are. To list those conversations again, stop the sandbox and put the missing database back.",
            };
        case "salvaged":
            return {
                kind: "unreadable",
                reason: "io",
                detail: `It was damaged (${recovery.reason}), so it was set aside and the ${String(recovery.conversations)} conversations that could still be read were copied into a new one.`,
                fix: `The damaged file is kept at ${volumePath(recovery.aside)}: a conversation missing from the list may still be in it.`,
            };
        case "replaced":
            return {
                kind: "unreadable",
                reason: "io",
                detail: `It was damaged (${recovery.reason}) and nothing could be copied out of it, so it was set aside and an empty one was made.`,
                fix: `The damaged file is kept at ${volumePath(recovery.aside)}, and every conversation's folder stays on the volume.`,
            };
        case "memory":
            return {
                kind: "unreadable",
                reason: "io",
                detail: `The disk would not let it be opened (${recovery.reason}), so this run keeps its conversations in memory and loses them when it stops.`,
                fix: "Nothing was changed on the disk. Make sure the sandbox's history volume is writable and has room, then restart the sandbox: the earlier conversations are listed again.",
            };
    }
};

/** Tells the owner of a file found damaged while the sandbox ran, whose rows were all in memory (memory/memory-database.ts). */
export const reportRemade = (path: string, aside: string, reason: string): void =>
    recordStandingProblem(path, {
        kind: "unreadable",
        reason: "io",
        detail: `It was found damaged while the sandbox ran (${reason}), so it was set aside and written again from memory. No conversation was lost.`,
        fix: `The damaged file is kept at ${volumePath(aside)} and can be deleted. If this happens again, check the disk the sandbox is on.`,
    });

// Throws only ConversationsUpgradeError, for a sound file this build could not upgrade; for anything else the last resort
// is a database in memory, which serves this run and keeps nothing.
export const openConversationsDbAtBoot = ({ historyRoot, check, logger, now = Date.now }: BootOpen): OpenedConversationsDb => {
    const path = conversationsDbPath(historyRoot);
    let opened: OpenedConversationsDb;
    try {
        opened = openOnDisk(path, historyRoot, check, now);
    } catch (error) {
        if (error instanceof ConversationsUpgradeError) {
            throw error;
        }
        opened = { db: openConversationsDb(IN_MEMORY), recovery: { kind: "memory", reason: errorMessage(error) } };
    }
    if (opened.recovery !== undefined) {
        logger.error({ recovery: opened.recovery, path }, "conversations: the database was not as the last run left it; nothing was deleted");
        recordStandingProblem(path, problemOf(opened.recovery));
    }
    return opened;
};
