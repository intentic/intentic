import { randomBytes } from "node:crypto";
import { mkdir, realpath, rm, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { readTextIfExists, writeFileAtomic } from "@intentic/base/fs";
import { parseJsonOr } from "@intentic/base/json";
import type { ProcessIdentity } from "@intentic/base/proc-stat";
import { z } from "zod";
import { engineBinary } from "../../../engines/engine-resolve.js";
import { heldRoot, killIdentity, stillRuns } from "../../../sessions/held-files.js";
import type { GeminiModelRow, OpenCodeConfig } from "../opencode-config.js";
import type { OpenCodeRouteEntry } from "../hosted/opencode-routes.js";

// WHERE THE SHARED `opencode serve` IS WHEN IT OUTLIVES THE DAEMON. One record names it, under the run directory, which
// goes with the container: the processes by pid and start, where it answers and with what credential, the program it is,
// and what it was configured with at its start, which nothing it answers says. Every path here is root's alone: whoever
// reads the credential can have the server run anything.

const RECORD_VERSION = 1;

const IdentitySchema = z.object({ pid: z.number().int().positive(), startTimeTicks: z.number().int().nonnegative() });

type Providers = NonNullable<OpenCodeConfig["providers"]>;

const ServerRecordSchema = z.object({
    v: z.literal(RECORD_VERSION),
    // The folder of its holder's socket and logs, and of the credential a turn's tape reads (session-tape.ts).
    dir: z.string(),
    url: z.string(),
    authorization: z.string(),
    // The program, by its file: another version is another file.
    program: z.string(),
    holder: IdentitySchema,
    agent: IdentitySchema,
    // What its sessions reach the daemon's own tools through (agent/run/held/relay).
    relay: IdentitySchema.extend({ origin: z.string() }).optional(),
    // What it was booted with (opencode.ts Booted).
    shielded: z.boolean(),
    geminiModels: z.custom<readonly GeminiModelRow[]>(Array.isArray),
    routes: z.custom<readonly OpenCodeRouteEntry[]>(Array.isArray),
    providers: z.custom<Providers>((value) => typeof value === "object" && value !== null),
});
export type ServerRecord = z.infer<typeof ServerRecordSchema>;

/** Beside the held turns' own records and never among them: those are read as one record per run (held-files.ts). */
const serversRoot = (): string => join(heldRoot(), "opencode");
const recordPath = (): string => join(serversRoot(), "server.json");

export const holderSocketIn = (dir: string): string => join(dir, "sock");
/** The credential as curl reads it, so it is on no command line. */
export const authFileIn = (dir: string): string => join(dir, "auth");

/** A folder of its own for each server, since the one before it may still be ending. */
export const newServerDir = async (): Promise<string> => {
    const dir = join(serversRoot(), randomBytes(4).toString("hex"));
    await mkdir(dir, { recursive: true, mode: 0o700 });
    return dir;
};

export const writeAuthFile = (dir: string, authorization: string): Promise<void> => writeFileAtomic(authFileIn(dir), `header = "authorization: ${authorization}"\n`, 0o600);

export const writeServerRecord = (record: ServerRecord): Promise<void> => writeFileAtomic(recordPath(), JSON.stringify(record), 0o600);

/** The server an earlier daemon left, or undefined where none is on file that this build reads. */
export const readServerRecord = async (): Promise<ServerRecord | undefined> => {
    const text = await readTextIfExists(recordPath());
    return text === undefined ? undefined : ServerRecordSchema.safeParse(parseJsonOr(text, undefined)).data;
};

/** Forgets one server; the record only where it is still that one's. */
export const removeServer = async (dir: string): Promise<void> => {
    if ((await readServerRecord())?.dir === dir) {
        await rm(recordPath(), { force: true });
    }
    await rm(dir, { recursive: true, force: true });
};

const ENDED_WITHIN_MS = 5_000;
const LOOK_MS = 20;

/** Ends a server nobody goes on with, and what it runs with it: it goes with its holder. */
export const endServer = async ({ dir, holder, agent, relay }: Pick<ServerRecord, "dir" | "holder" | "agent" | "relay">): Promise<void> => {
    killIdentity(holder);
    killIdentity(relay);
    // allow(product-polling): processes that are not this daemon's children announce no end in Node (no pidfd); bounded, and over in milliseconds.
    for (const end = Date.now() + ENDED_WITHIN_MS; Date.now() < end && [holder, agent].some(stillRuns); ) {
        await sleep(LOOK_MS);
    }
    await removeServer(dir);
};

export const sameIdentity = (one: ProcessIdentity | undefined, other: ProcessIdentity | undefined): boolean =>
    one !== undefined && one.pid === other?.pid && one.startTimeTicks === other.startTimeTicks;

/** The binary a command names, as the holder is told it: by its whole path, whatever PATH the holder has. */
export const binaryPath = async (command: string): Promise<string | undefined> => {
    const names = isAbsolute(command) ? [command] : (process.env["PATH"] ?? "").split(delimiter).map((dir) => join(dir, command));
    for (const name of names) {
        // a folder of PATH without it is the ordinary case
        const found = await realpath(name).catch(() => undefined);
        if (found !== undefined) {
            return found;
        }
    }
    return undefined;
};

/** The program this daemon would start. */
export const openCodeNow = async (): Promise<string | undefined> => programOf((await engineBinary("opencode")) ?? "opencode");

/** Names a program by its file (path, size and when it was written), since asking `--version` starts it for half a second. */
export const programOf = async (command: string): Promise<string | undefined> => {
    const path = await binaryPath(command);
    const file = path === undefined ? undefined : await stat(path).catch(() => undefined);
    return path === undefined || file === undefined ? undefined : `${path}:${String(file.size)}:${String(Math.floor(file.mtimeMs))}`;
};
