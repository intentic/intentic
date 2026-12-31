import { access, appendFile, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { undefinedIfMissing } from "@intentic/base/errors";
import { readTextIfExists, writeFileAtomic } from "@intentic/base/fs";
import { parseJsonOr } from "@intentic/base/json";
import { type ProcessIdentity, processIdentity, sameProcess } from "@intentic/base/proc-stat";
import { z } from "zod";
import { runLogDir } from "./turn-transcript.js";
import type { Services } from "../composition.js";

// WHERE A HELD AGENT IS ON DISK (README of _sandbox/run-holder). Under the run directory, which goes with the container:
// one record per held run, what a daemon needs to take its agent over, and the holder's socket beside it. Under the
// conversation's own unit on the history volume: the holder's logs of what the agent said and was told, which hold what a
// session file holds and are as private (0600). Both go once the run is recorded.

/** Where the records and sockets are. Short on purpose: a socket's path may be 107 bytes. */
export const heldRoot = (): string => process.env["INTENTIC_HELD_DIR"] ?? "/run/intentic/held";

const IdentitySchema = z.object({ pid: z.number().int().positive(), startTimeTicks: z.number().int().nonnegative() });

// What of a record a later build may read differently: one written under another number is not taken over.
const RECORD_VERSION = 1;

const HeldRecordSchema = z.object({
    v: z.literal(RECORD_VERSION),
    run: z.string(),
    conversationId: z.string(),
    // The turn's id in the activity log and the usage ledger, kept so its rows stay one turn's.
    turnId: z.string(),
    // The runtime the agent is of (agent-runtimes.ts); none is Claude Code, whose were the first to be held.
    runtime: z.string().optional(),
    // The CLI the agent runs, by its package and version: what is said to it has to be in its words.
    engine: z.string(),
    // The account the turn runs on, and the session it resumed.
    account: z.string().optional(),
    resumed: z.string().optional(),
    // What the resumed session had spent when the agent opened it, which its first result counts again (carried-cost.ts).
    carriedCostUsd: z.number(),
    // Digests of what the agent was handed to speak to this daemon with, never the secrets themselves: a later daemon mints
    // its own and takes these for the same turn's.
    tokens: z.object({ oauth: z.string().optional(), mounts: z.string().optional(), proof: z.string().optional() }),
    // The repositories' refs as the turn opened (conversations/worktrees/stray-work.ts).
    refs: z.record(z.string(), z.array(z.string())).optional(),
    holder: IdentitySchema,
    agent: IdentitySchema,
    // The process holding the turn's mount namespace open, for an isolated turn.
    anchor: IdentitySchema.optional(),
    // What the agent reaches the daemon's door through, and where that answers (agent/run/held/relay).
    relay: IdentitySchema.extend({ origin: z.string() }).optional(),
    // The holder of the server its session is on, for an agent that is one server for every turn (runtimes/opencode/held).
    // `relay` is what every session of that server reaches the daemon's door through; it ends with the server, not with a turn.
    server: IdentitySchema.extend({ relay: IdentitySchema.optional() }).optional(),
    // The folder of the holder's logs.
    logs: z.string(),
    // The turn's settlement had begun: what it spent may be on the ledger already.
    settling: z.boolean(),
    // When daemons took this agent over, epoch ms.
    taken: z.array(z.number()),
});
export type HeldRecord = z.infer<typeof HeldRecordSchema>;

export interface HeldPaths {
    readonly record: string;
    readonly socket: string;
}

const RECORD_SUFFIX = ".json";

export const heldPaths = (run: string, root: string = heldRoot()): HeldPaths => ({ record: join(root, `${run}${RECORD_SUFFIX}`), socket: join(root, `${run}.sock`) });

const besidePrefix = (run: string): string => `${run}-`;

/** The socket of a program that run `run` keeps beside its agent (held-run.ts `placeBeside`), whose holder leaves it behind as every holder does. */
export const besideSocket = (run: string, name: string, root: string = heldRoot()): string => join(root, `${besidePrefix(run)}${name}.sock`);

const LOGS_PREFIX = "held-";

/** Where the holder of run `run` keeps its logs: the conversation's own unit, beside the run's log. */
export const heldLogs = (services: Pick<Services, "config">, conversationId: string, run: string): string => join(runLogDir(services, conversationId), `${LOGS_PREFIX}${run}`);

/** Written whole, and before the agent is told anything: an agent at work always has a record. */
export const writeHeldRecord = async (record: HeldRecord, root: string = heldRoot()): Promise<void> => {
    await mkdir(root, { recursive: true, mode: 0o700 });
    await writeFileAtomic(heldPaths(record.run, root).record, JSON.stringify(record), 0o600);
};

const recordIn = (text: string): HeldRecord | undefined => HeldRecordSchema.safeParse(parseJsonOr(text, undefined)).data;

/** The record of run `run`, or undefined where there is none this build reads. */
export const readHeldRecord = async (run: string, root: string = heldRoot()): Promise<HeldRecord | undefined> => {
    // no record is the ordinary case: the run was not held.
    const text = await readTextIfExists(heldPaths(run, root).record);
    return text === undefined ? undefined : recordIn(text);
};

/** Every record left, readable or not: one this build cannot read is named by its run alone, and only ever cleared. */
export const heldRecords = async (root: string = heldRoot()): Promise<{ readonly run: string; readonly record: HeldRecord | undefined }[]> => {
    const names = (await readdir(root).catch(undefinedIfMissing)) ?? [];
    return Promise.all(
        names
            .filter((name) => name.endsWith(RECORD_SUFFIX))
            .map(async (name) => ({ run: name.slice(0, -RECORD_SUFFIX.length), record: recordIn((await readFile(join(root, name), "utf8").catch(undefinedIfMissing)) ?? "") })),
    );
};

/** The record goes last: cut half way, the next boot still finds the run by it, and without its logs takes nothing over. */
export const removeHeld = async (run: string, logs: string | undefined, root: string = heldRoot()): Promise<void> => {
    const { record, socket } = heldPaths(run, root);
    if (logs !== undefined) {
        await rm(logs, { recursive: true, force: true });
    }
    await rm(socket, { force: true });
    for (const name of ((await readdir(root).catch(undefinedIfMissing)) ?? []).filter((name) => name.startsWith(besidePrefix(run)))) {
        await rm(join(root, name), { force: true });
    }
    await rm(record, { force: true });
};

const ENDED_WITHIN_MS = 5_000;
const LOOK_MS = 20;

/** Ends an agent no turn goes on with, and removes what was kept of it. What it started is the boot's sweep to end. */
export const endHeld = async (run: string, record: HeldRecord | undefined, root: string = heldRoot()): Promise<void> => {
    // The agent goes with its holder (its README), and is gone before the same turn starts another in its place.
    killIdentity(record?.holder);
    killIdentity(record?.anchor);
    killIdentity(record?.relay);
    // allow(product-polling): processes that are not this daemon's children announce no end in Node (no pidfd); bounded, and over in milliseconds.
    for (const end = Date.now() + ENDED_WITHIN_MS; Date.now() < end && [record?.holder, record?.agent].some(stillRuns); ) {
        await setTimeout(LOOK_MS);
    }
    await removeHeld(run, record?.logs, root);
};

/** Logs of runs with no record left, which a container that was replaced leaves on the history volume. */
export const removeOrphanLogs = async (dir: string, root: string = heldRoot()): Promise<void> => {
    const names = ((await readdir(dir).catch(undefinedIfMissing)) ?? []).filter((name) => name.startsWith(LOGS_PREFIX));
    for (const name of names) {
        if ((await readHeldRecord(name.slice(LOGS_PREFIX.length), root)) === undefined) {
            await rm(join(dir, name), { recursive: true, force: true });
        }
    }
};

/** A process by pid and start, so a pid handed on since is not taken for it. */
export const identityOf = (pid: number): ProcessIdentity | undefined => processIdentity(pid);

export const stillRuns = (identity: ProcessIdentity | undefined): boolean => identity !== undefined && sameProcess(identity);

/** Kills one process for good, if it is still the one named. */
export const killIdentity = (identity: ProcessIdentity | undefined, signal: NodeJS.Signals = "SIGKILL"): void => {
    if (identity === undefined || !sameProcess(identity)) {
        return;
    }
    try {
        process.kill(identity.pid, signal);
    } catch {
        // gone between the two, which is what was asked.
    }
};

// What the holder leaves in its log folder (_sandbox/run-holder).
export const HOLDER_FILES = { output: "out.log", input: "in.log", errors: "err.log", exit: "exit", whole: "whole" } as const;

// What a turn's loop notes beside them, one JSON value a line: what the daemon after this one has no other way to know.
const NOTES = "notes.jsonl";

export const appendNote = (logs: string, note: unknown): Promise<void> => appendFile(join(logs, NOTES), `${JSON.stringify(note)}\n`, { mode: 0o600 });

/** The notes a loop kept. What a daemon was cut in the middle of writing was acted on by nobody. */
export const readNotes = async (logs: string): Promise<readonly unknown[]> =>
    ((await readTextIfExists(join(logs, NOTES))) ?? "")
        .split("\n")
        .flatMap((line) => {
            const note = parseJsonOr(line, undefined);
            return note === undefined ? [] : [note];
        });

export const present = (path: string): Promise<boolean> =>
    access(path).then(
        () => true,
        () => false,
    );
