import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { cachedAsync } from "@intentic/base/held";
import { HISTORY_ROOT } from "@intentic/constants";
import { type EngineId, type EngineQuarantine, EngineQuarantineSchema } from "@intentic/sandbox-contract/schemas/engines";
import { z } from "zod";
import { opt } from "../opt.js";
import { defineDocument } from "../store/evolution/documents.js";
import type { JsonFile } from "../store/json-file.js";
import { openDocument } from "../store/open-document.js";
import { runCheck } from "../workload/run-check.js";

// Versions of the upstream engines, held on the daemon's volume (/history) outside the image so they survive container
// recreate and stay off the workspace sync. Each version gets its own directory, never upgraded in place; the pointer
// only moves after the new copy verifies. `state.json` is data, not a symlink: it names active, previous, and every
// refusal.

export interface EngineState {
    // Store version turns use; absent means the image's copy (fresh sandbox, failed install, or image channel).
    readonly active?: string;
    // Kept one step back so revert is a pointer move; absent until a second version is ever activated.
    readonly previous?: string;
    // Versions installed then refused, with reason; keeps a bad publish from being retried every check.
    readonly quarantined: readonly EngineQuarantine[];
}

const EngineStateSchema = z.object({
    active: z.string().optional(),
    previous: z.string().optional(),
    quarantined: z.array(EngineQuarantineSchema).default([]),
});

// One per engine (`engines/<id>/state.json` on the daemon volume, or under INTENTIC_ENGINES_DIR): declared for its shape
// and its conversions, which its reader runs; the boot step does not look for it, since the directory can move.
export const engineStateDocument = defineDocument({
    root: "history",
    path: "engines/<engine>/state.json",
    portability: "derived",
    boot: false,
    schema: EngineStateSchema,
});

// Refusals remembered per engine; enough to show a pattern on the card, bounded against a runaway upstream.
const QUARANTINE_KEPT = 6;

// Read per call rather than cached, so a suite can point it at a fixture tree; defaults to the daemon volume, beside
// the activity and usage ledgers. Also where a fenced turn is handed the engines from (turn-sandbox.ts).
export const enginesRoot = (): string => process.env["INTENTIC_ENGINES_DIR"] ?? join(HISTORY_ROOT, "engines");

export const engineDir = (id: EngineId): string => join(enginesRoot(), id);
export const engineVersionDir = (id: EngineId, version: string): string => join(engineDir(id), "versions", version);

// A handle per call: every handle on one path shares its write queue (queueOnFile), so a suite that moves the root
// mid-run simply opens the new tree's file.
const stateFile = (id: EngineId): JsonFile<EngineState> =>
    openDocument(engineStateDocument, join(engineDir(id), "state.json"), {
        // Via `opt`, not a spread: exactOptionalPropertyTypes treats absent and undefined fields as different.
        read: (parsed): EngineState => ({ ...opt("active", parsed.active), ...opt("previous", parsed.previous), quarantined: parsed.quarantined }),
        fallback: () => ({ quarantined: [] }),
    });

export const readEngineState = (id: EngineId): Promise<EngineState> => stateFile(id).read();

// Every version on disk; order is not promised; a directory listing is alphabetical, so "2.1.9" sorts after "2.1.10".
// Callers needing order compare versions themselves.
export const installedVersions = async (id: EngineId): Promise<string[]> =>
    readdir(join(engineDir(id), "versions"), { withFileTypes: true })
        .then((entries) => entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name))
        .catch(() => []);

// Makes a version the one turns use, keeping what it replaced as `previous`. Only set when the outgoing version was
// itself a store version; activating over the image leaves `previous` alone.
export const activateVersion = async (id: EngineId, version: string): Promise<EngineState> =>
    stateFile(id).update((current) => ({
        ...current,
        active: version,
        ...(current.active === undefined || current.active === version ? {} : { previous: current.active }),
        quarantined: current.quarantined.filter((entry) => entry.version !== version),
    }));

// Stops using the store; the image's copy serves the next turn. `previous` is kept deliberately, so reverting to stock
// does not lose the download.
export const deactivate = async (id: EngineId): Promise<EngineState> => stateFile(id).update(({ active: _active, ...rest }) => ({ ...rest }));

// Refuses a version for automatic selection and falls back off it if it was active; the path for a copy that installs
// cleanly but will not run.
export const quarantineVersion = async (id: EngineId, version: string, reason: string, at: string): Promise<EngineState> =>
    stateFile(id).update(({ active, ...rest }) => ({
        ...rest,
        // Dropped, not set to undefined: an absent `active` means the image's copy serves the next turn.
        ...opt("active", active === version ? undefined : active),
        quarantined: [{ version, reason, at }, ...rest.quarantined.filter((entry) => entry.version !== version)].slice(0, QUARANTINE_KEPT),
    }));

export const isQuarantined = (state: EngineState, version: string): boolean => state.quarantined.some((entry) => entry.version === version);

// Deletes every version except active and previous; called after an install so the store holds at most those two, never
// a stale extra download.
export const collectGarbage = async (id: EngineId): Promise<string[]> => {
    const { active, previous } = await readEngineState(id);
    const keep = new Set([active, previous].filter((version): version is string => version !== undefined));
    const removable = (await installedVersions(id)).filter((version) => !keep.has(version));
    await Promise.all(removable.map((version) => rm(engineVersionDir(id, version), { recursive: true, force: true })));
    return removable;
};

/* WHAT A KEPT VERSION TAKES ON DISK, MEASURED ONCE (2026-12-26). A version is written whole by its install and never changed
   after, so its size stands for as long as its folder does; a version collected or removed by hand is no longer listed
   and counts for nothing. Measured on every read of the card, it was one stat for each of 23,000 files, all asked at once
   and in front of whatever else the daemon had to read. `find` lists the sizes off the loop. */
const MEASURE_TIMEOUT_MS = 60_000;
const measured = cachedAsync<string, number>({ ttlMs: 24 * 60 * 60_000 });

export const engineDiskBytes = async (id: EngineId): Promise<number> => {
    const versions = await installedVersions(id);
    // A size that could not be read counts as nothing this time, and is asked for again the next.
    const sizes = await Promise.all(versions.map((version) => directoryBytes(engineVersionDir(id, version)).catch(() => 0)));
    return sizes.reduce((total, size) => total + size, 0);
};

// Sizes, not blocks: answers what deleting this would free; a symlink's own size is noise here.
const directoryBytes = async (dir: string): Promise<number> => {
    // The folder's own identity in the key: the same version installed again after its folder went is another measure.
    const { ino, ctimeMs } = await stat(dir);
    return measured.get(`${dir}\u0000${ino}\u0000${ctimeMs}`, async () => {
        const ran = await runCheck({
            argv: ["find", dir, "-type", "f", "-printf", "%s\\n"],
            timeoutMs: MEASURE_TIMEOUT_MS,
            workload: { class: "command" },
            kind: "probe",
            captureBytes: 16 * 1024 * 1024,
        });
        if (ran.exitCode !== 0) {
            throw new Error(`${dir} could not be measured: ${ran.spawnError ?? ran.ended ?? ran.stderr.trim().slice(0, 200)}`);
        }
        return ran.stdout.split("\n").reduce((total, line) => total + Number(line), 0);
    });
};
