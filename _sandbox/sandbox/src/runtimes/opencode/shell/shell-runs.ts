import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readTextIfExists } from "@intentic/base/fs";
import { parseJsonOr } from "@intentic/base/json";
import { z } from "zod";
import type { SessionDoor } from "../held/session-door.js";

// What of a shell call a daemon after this one needs, where OpenCode's server outlives the daemon (held/held-server.ts):
// the shell goes on with the command, and comes back to have what it printed masked, and to be told what became of it,
// by whichever daemon answers its socket then. One owner-only file per run, beside the socket.

const RunSchema = z.object({
    session: z.string(),
    at: z.number(),
    masked: z.boolean(),
    // The pane call it went to (agent-terminals.ts ForegroundCall), the command in its reference form.
    pane: z.object({ dir: z.string(), command: z.string(), session: z.string(), description: z.string().optional(), startedAt: z.number() }).optional(),
});
export type ShellRun = z.infer<typeof RunSchema>;

/** How long a shell waits for a daemon, by the file it reads that from: as long as the server itself waits for one. */
export const SHELL_WAITS_MS = 10 * 60_000;
export const SHELL_WAITS_FILE = "held";

export interface HeldShell {
    // Who answers for a session, waited for where its turn is one this daemon has still to take up.
    readonly door: Pick<SessionDoor, "judgeOf">;
}

export interface ShellRuns {
    readonly keep: (run: string, facts: ShellRun) => Promise<void>;
    readonly find: (run: string) => Promise<ShellRun | undefined>;
    readonly drop: (run: string) => Promise<void>;
    /** No server is left whose shells could come back. */
    readonly clear: () => Promise<void>;
}

// The door mints a run's id as a UUID; anything else names no file of its.
const RunId = z.uuid();

export const shellRuns = (dir: string): ShellRuns => {
    const folder = join(dir, "runs");
    const pathOf = (run: string): string | undefined => (RunId.safeParse(run).success ? join(folder, `${run}.json`) : undefined);
    return {
        keep: async (run, facts) => {
            const path = pathOf(run);
            if (path !== undefined) {
                await mkdir(folder, { recursive: true, mode: 0o700 });
                await writeFile(path, JSON.stringify(facts), { mode: 0o600 });
            }
        },
        find: async (run) => {
            const path = pathOf(run);
            const text = path === undefined ? undefined : await readTextIfExists(path);
            return text === undefined ? undefined : RunSchema.safeParse(parseJsonOr(text, undefined)).data;
        },
        drop: async (run) => {
            const path = pathOf(run);
            if (path !== undefined) {
                await rm(path, { force: true });
            }
        },
        clear: () => rm(folder, { recursive: true, force: true }),
    };
};
