import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import { serialLock } from "@intentic/base/async";
import { errnoCode, errorMessage } from "@intentic/base/errors";
import { LOG_ROTATE_BYTES } from "@intentic/local-agent";
import { baseDir } from "../config.js";
import { auditPath } from "./config.js";

// Every accepted/refused call, appended as JSON on the machine (not the sandbox), so a user can see what actually ran
// without asking the agent. Best-effort and non-blocking; nothing reads it back to decide anything.

/* HOW BIG THE RECORD MAY GET (2026-10-05). It grew without limit on every machine. Like the agent's log, it is set aside
   as `audit.jsonl.1` once it reaches LOG_ROTATE_BYTES, so the pair is bounded at twice that and the latest calls before
   the roll are still there to read. The writer opens the file by name for every line, so unlike machine.log it can roll
   it itself; the device upkeep (upkeep/retention.ts) rolls it too, for an agent that wrote nothing lately. Both go through
   one queue in this process, so a roll never lands between a size check and the line it was for. */
export const AUDIT_ROLL_BYTES = LOG_ROTATE_BYTES;

const inTurn = serialLock();
// Avoid calling mkdir + stat before every single audit append: track the directory once and track approximate size so
// we only stat on startup, after a roll, or when approaching the limit (or every STAT_EVERY appends for external writers).
const STAT_EVERY = 128;
let dirReady = false;
let estimatedSize: number | undefined;
let writesSinceStat = 0;

// Whether it rolled. A record that is not there is not too big.
const rollNow = async (path: string, limit: number): Promise<boolean> => {
    // a record that is not there yet has nothing to roll
    const size = await stat(path).then(
        (file) => file.size,
        () => 0,
    );
    if (path === auditPath) {
        estimatedSize = size;
        writesSinceStat = 0;
    }
    if (size < limit) {
        return false;
    }
    await rename(path, `${path}.1`);
    if (path === auditPath) {
        estimatedSize = 0;
    }
    return true;
};

export const rollAudit = async (path: string = auditPath, limit: number = AUDIT_ROLL_BYTES): Promise<boolean> => await inTurn(async () => await rollNow(path, limit));

export const audit = async (entry: { tool: string; ok: boolean; detail: string }): Promise<void> => {
    try {
        await inTurn(async () => {
            if (!dirReady) {
                await mkdir(baseDir, { recursive: true, mode: 0o700 });
                dirReady = true;
            }
            const line = `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`;
            const lineBytes = Buffer.byteLength(line, "utf8");
            if (estimatedSize === undefined || estimatedSize + lineBytes >= AUDIT_ROLL_BYTES || writesSinceStat >= STAT_EVERY) {
                // a record that cannot be rolled is still written to; the size bound waits for the next line
                await rollNow(auditPath, AUDIT_ROLL_BYTES).catch(() => false);
            }
            try {
                await appendFile(auditPath, line, { encoding: "utf8", mode: 0o600 });
            } catch (error) {
                if (errnoCode(error) === "ENOENT") {
                    await mkdir(baseDir, { recursive: true, mode: 0o700 });
                    await appendFile(auditPath, line, { encoding: "utf8", mode: 0o600 });
                } else {
                    throw error;
                }
            }
            estimatedSize = (estimatedSize ?? 0) + lineBytes;
            writesSinceStat += 1;
        });
    } catch (error) {
        // A failed write must not block the call it records, but the gap in the record lands in the agent's log.
        // a line of the resident agent's own log, which its supervisor captures from stderr
        process.stderr.write(`audit: could not record ${entry.tool} in ${auditPath} (${errorMessage(error)})\n`);
    }
};
