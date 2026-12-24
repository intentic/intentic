import { rm, stat, truncate } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { sessionPaths } from "../../../../sessions/jail-store.js";
import { thawClaudeSession } from "../../../../sessions/session-freeze.js";

/* A CALLED-BACK TURN LEAVES NOTHING IN ITS SESSION. Claude Code writes the person's message into the session file as it
   starts, before it sends anything, so a turn called back in that second would still be there for the next one to resume:
   words taken back, read by the model all the same. The file only ever grows at its end, so its length before the runtime
   starts is all it takes to put it back. */

/** The session's file as it stands before the runtime starts, and what puts it back so. */
export const markSession = async (store: string, sessionId: string): Promise<() => Promise<void>> => {
    // Whole again first, as the runtime will read it: a length taken of the compressed copy would be no length of it.
    await thawClaudeSession(store, sessionId);
    const file = (await sessionPaths(store, sessionId)).find((path) => path.endsWith(`${sessionId}.jsonl`));
    const before = file === undefined ? undefined : await stat(join(store, file)).catch(undefinedIfMissing);
    if (file === undefined || before === undefined) {
        return async () => undefined;
    }
    return async () => {
        const now = await stat(join(store, file)).catch(undefinedIfMissing);
        // The same file, longer: anything else is not what this turn appended, and is left alone.
        if (now !== undefined && now.ino === before.ino && now.size > before.size) {
            await truncate(join(store, file), before.size);
        }
    };
};

/** Everything a session this turn opened holds in the store, gone with the turn. */
export const dropSession = async (store: string, sessionId: string): Promise<void> => {
    await Promise.all((await sessionPaths(store, sessionId)).map((path) => rm(join(store, path), { recursive: true, force: true })));
};
