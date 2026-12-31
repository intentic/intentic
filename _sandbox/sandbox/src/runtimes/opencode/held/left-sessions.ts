import type { OpenCodeClient, OpenCodeEvent } from "@opencode/client";
import { errorMessage } from "@intentic/base/errors";
import type { ProcessIdentity } from "@intentic/base/proc-stat";
import { heldRecords } from "../../../sessions/held-files.js";
import { lookOnEvents, type OpenCodeEvents } from "../opencode-events.js";
import { isExecutionEnd } from "../opencode-turn.js";
import type { LeftSession } from "./held-session.js";
import { sameIdentity } from "./server-record.js";
import type { SessionDoor } from "./session-door.js";
import { readTurnFile } from "./turn-file.js";

// WHAT A SERVER AN EARLIER DAEMON LEFT IS DOING, AND FOR WHOM. Its sessions worked on while no daemon was there. One of a
// turn that this daemon goes on with is handed to that turn; every other is ended here before any turn is run again, so
// no turn ever has two agents at work on it.

/** The sessions of the cut turns that were at work on the server held by `holder`, by what each turn wrote down. */
export const cutSessions = async (holder: ProcessIdentity): Promise<readonly string[]> => {
    const records = (await heldRecords()).flatMap(({ record }) => (record !== undefined && sameIdentity(record.server, holder) ? [record] : []));
    // a turn whose file cannot be read is not gone on with, so nothing of it is expected.
    const turns = await Promise.all(records.map(({ logs }) => readTurnFile(logs).catch(() => undefined)));
    return [...new Set(turns.flatMap((turn) => turn?.messages.map(({ sessionId }) => sessionId) ?? []))];
};

export interface LeftSessions {
    /** The holder of the server they are on. */
    readonly server: ProcessIdentity;
    /** Ends every session at work that no cut turn is expected to go on with. */
    readonly endStrays: () => Promise<void>;
    /** The session of a cut turn that goes on, or undefined where this server has none of that name to go on with. */
    readonly takeUp: (root: string) => LeftSession | undefined;
    /** Ends what a session no turn goes on with is doing, its subagents' work and its shells with it. */
    readonly end: (root: string) => Promise<void>;
    /** Ends it where a cut turn's could still be at work in it: another turn is about to speak to that session. */
    readonly alone: (root: string) => Promise<void>;
    /** Every cut turn has been looked at: whatever was expected and not taken up is ended, and nothing new is expected. */
    readonly recovered: () => Promise<void>;
    /** One of the server's events: a session that was ended and starts again by itself is ended again. */
    readonly heard: (event: OpenCodeEvent) => void;
}

interface LeftServerParts {
    readonly server: ProcessIdentity;
    readonly client: OpenCodeClient;
    readonly events: Pick<OpenCodeEvents, "listen">;
    readonly door: SessionDoor;
    // A turn of this daemon's answers for the session.
    readonly judged: (session: string) => boolean;
    // Ends the server with everything on it: the way out where a session will not end.
    readonly endServer: (why: string) => Promise<void>;
}

// How long an interrupted session gets to stop; one that takes longer goes with its server.
const ENDED_WITHIN_MS = 10_000;

export const leftSessions = ({ server, client, events, door, judged, endServer }: LeftServerParts): LeftSessions => {
    const taken = new Set<string>();
    const over = new Set<string>();
    // Each session's topmost ancestor. A session keeps its parent for good, so each is asked about once.
    const roots = new Map<string, string>();
    const rootOf = async (session: string): Promise<string> => {
        const known = roots.get(session);
        if (known !== undefined) {
            return known;
        }
        // a session that cannot be read is taken for its own root, which nobody expects.
        const parent = await client.session.get({ sessionID: session }).then(
            (info) => info.parentID,
            () => undefined,
        );
        if (parent !== undefined) {
            door.child(session, parent);
        }
        const root = parent === undefined ? session : await rootOf(parent);
        roots.set(session, root);
        return root;
    };
    const atWork = async (root: string): Promise<readonly string[]> => {
        const active = Object.keys(await client.session.active());
        const beneath = await Promise.all(active.map(rootOf));
        return active.filter((_, at) => beneath[at] === root);
    };
    // Its background shells would wake it as they end.
    const stopShells = async (root: string): Promise<void> => {
        const { location } = await client.session.get({ sessionID: root });
        const { data } = await client.shell.list({ location });
        await Promise.all(
            data.map(async ({ id, metadata }) => {
                const owner = metadata["sessionID"];
                if (typeof owner === "string" && (await rootOf(owner)) === root) {
                    // one that ended meanwhile has nothing left to stop
                    await client.shell.remove({ id, location }).catch(() => undefined);
                }
            }),
        );
    };
    const stop = async (root: string): Promise<boolean> => {
        const looked = await lookOnEvents(
            events,
            isExecutionEnd,
            async () => {
                const working = await atWork(root);
                await Promise.all(working.map((sessionID) => client.session.interrupt({ sessionID })));
                return working.length === 0;
            },
            ENDED_WITHIN_MS,
        );
        return looked === "found";
    };
    const ending = new Map<string, Promise<void>>();
    const end = (root: string): Promise<void> => {
        const under = ending.get(root) ?? endNow(root).finally(() => ending.delete(root));
        ending.set(root, under);
        return under;
    };
    const endNow = async (root: string): Promise<void> => {
        over.add(root);
        try {
            const stopped = await stop(root);
            // a session OpenCode no longer has kept no shells either.
            await stopShells(root).catch(() => undefined);
            if (!stopped || !(await stop(root))) {
                await endServer(`the session ${root} would not stop`);
            }
        } catch (error) {
            await endServer(`the session ${root} could not be stopped (${errorMessage(error)})`);
        } finally {
            door.settle(root);
        }
    };
    return {
        server,
        takeUp: (root) => {
            if (!door.expected().includes(root)) {
                return undefined;
            }
            taken.add(root);
            return { stands: () => door.settle(root), end: () => end(root) };
        },
        end,
        alone: async (root) => {
            if (ending.has(root) || door.expected().includes(root)) {
                await end(root);
            }
        },
        endStrays: async () => {
            const working = new Set(await Promise.all(Object.keys(await client.session.active()).map(rootOf)));
            const expected = new Set(door.expected());
            await Promise.all([...working].map((root) => (expected.has(root) ? undefined : end(root))));
        },
        recovered: async () => {
            await Promise.all(door.expected().map((root) => (taken.has(root) ? undefined : end(root))));
            door.recovered();
        },
        heard: (event) => {
            if (event.type === "session.created" && event.data.parentID !== undefined) {
                door.child(event.data.sessionID, event.data.parentID);
                return;
            }
            if (event.type === "session.execution.started" && over.size > 0) {
                const { sessionID } = event.data;
                void rootOf(sessionID)
                    .then((root) => (over.has(root) && !judged(root) && !judged(sessionID) ? client.session.interrupt({ sessionID }) : undefined))
                    // a server that is gone took the session with it
                    .catch(() => undefined);
            }
        },
    };
};
