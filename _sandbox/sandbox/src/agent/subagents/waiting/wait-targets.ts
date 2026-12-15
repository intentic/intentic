import { watch } from "node:fs";
import { whenAborted } from "@intentic/base/async";
import type { ConversationActors } from "../../../conversations/actor/conversation-actors.js";
import { ROSTER } from "../../../conversations/actor/subagent-roster.js";
import { backgroundJobOf } from "../../tools/jobs/background-jobs.js";
import { pairLiveSubagents, type SubagentRecord } from "../subagents.js";
import { TASKS } from "../subagent-tasks.js";

/* A WAIT ON AN AGENT ID HANDED BACK MOMENTS AGO (2026-11-17, the shinobi-society audit). Claude Code's Agent tool answers
   with the child's agentId, and the roster knows an in-process child by its tool call's id until its meta file is read
   (pairLiveSubagents), which nothing did before a wait: `wait` on the agentId of a child launched a second earlier came
   back `unknown-target` at once, and the parent fell back to polling. A wait now resolves the name it was given the ways
   the runtime may have handed it out (the record's own id, its agentId, the CLI's task id), reads the meta files if none
   matches yet, and gives a child whose start the stream has not delivered yet a few seconds to appear: it looks again on
   each of the conversation's events (the stream's frames reach its actor, the child's start among them) and on each write
   in its children's subagent folders, where the meta files land, never on a clock (2026-12-07). */

// A call naming neither `target` nor `targets` waits on nothing; saying which to name beats guessing "any".
export const NO_TARGET =
    'Name what to wait on: `target` (a subagent\'s id, a background command\'s ID, "any" or "all"), or `targets` for several children as one.';

// How long a name that matches nothing yet is given.
const APPEAR_MS = 5_000;

type Actors = Pick<ConversationActors, "holdings" | "observe">;

/** The conversation's child the name stands for: its record's id, its agentId, or the task id the CLI gave it. */
export const childNamed = (actors: Pick<ConversationActors, "holdings">, conversationId: string, name: string): SubagentRecord | undefined => {
    const roster = actors.holdings(ROSTER);
    const direct = roster.of(conversationId).find((record) => record.id === name || record.agentId === name);
    if (direct !== undefined) {
        return direct;
    }
    const byTask = actors.holdings(TASKS).get(name);
    const record = byTask === undefined ? undefined : roster.get(byTask);
    return record?.conversationId === conversationId ? record : undefined;
};

// The folders the conversation's children's meta files land in, as far as its roster knows them yet.
const subagentDirsOf = (actors: Actors, conversationId: string): ReadonlySet<string> =>
    new Set(actors.holdings(ROSTER).of(conversationId).flatMap((record) => (record.turn.subagentsDir === undefined ? [] : [record.turn.subagentsDir])));

// Resolves at the conversation's next event, the next write in one of its children's subagent folders, `until`, or the
// abort, whichever comes first.
const nextMove = (actors: Actors, conversationId: string, until: number, signal: AbortSignal | undefined): Promise<void> =>
    new Promise((resolve) => {
        const stops: (() => void)[] = [];
        let moved = false;
        const move = (): void => {
            if (moved) {
                return;
            }
            moved = true;
            for (const stop of stops) {
                stop();
            }
            resolve();
        };
        const deadline = setTimeout(move, Math.max(0, until - Date.now()));
        deadline.unref();
        stops.push(() => clearTimeout(deadline));
        // A listener runs inside the actor's `send`: the look waits for the turn of the loop after it.
        stops.push(
            actors.observe((id) => {
                if (id === conversationId) {
                    setImmediate(move);
                }
            }),
        );
        for (const dir of subagentDirsOf(actors, conversationId)) {
            try {
                const watcher = watch(dir, { persistent: false }, move);
                // allow(silent-catch): a folder that stops being watchable leaves the conversation's events and the deadline.
                watcher.on("error", () => watcher.close());
                stops.push(() => watcher.close());
            } catch {
                // allow(silent-catch): a folder not made yet has no meta file to wait for; the child's start is an event.
            }
        }
        stops.push(whenAborted(signal, move));
    });

/**
 * The id to wait on for `name`: the child's own record id once it is found, else `name` as given (a background command's
 * id, "any", or a name that matched nothing within the grace, which the wait then answers as unknown).
 */
const targetNamed = async (actors: Actors, conversationId: string, name: string, signal?: AbortSignal, appearMs = APPEAR_MS): Promise<string> => {
    if (name === "any" || name === "all" || backgroundJobOf(actors, conversationId, name) !== undefined) {
        return name;
    }
    const deadline = Date.now() + appearMs;
    // Each pass after the first waits for something to have moved (nextMove), never for a clock.
    for (;;) {
        const found = childNamed(actors, conversationId, name);
        if (found !== undefined) {
            return found.id;
        }
        // allow(silent-catch): an unreadable meta dir pairs nothing this look; the next look reads it again.
        await pairLiveSubagents(actors).catch(() => undefined);
        const paired = childNamed(actors, conversationId, name);
        if (paired !== undefined) {
            return paired.id;
        }
        if (Date.now() >= deadline || signal?.aborted === true) {
            return name;
        }
        await nextMove(actors, conversationId, deadline, signal);
    }
};

/** `targetNamed` for a call's `target`, which may name nothing. */
export const waitTargetOf = async (actors: Actors, conversationId: string, name: string | undefined, signal?: AbortSignal, appearMs?: number): Promise<string | undefined> =>
    name === undefined ? undefined : targetNamed(actors, conversationId, name, signal, appearMs);

/** `targetNamed` over a call's `targets`, looked for together; undefined stays undefined ("all"). */
export const waitTargetsOf = async (
    actors: Actors,
    conversationId: string,
    names: readonly string[] | undefined,
    signal?: AbortSignal,
    appearMs?: number,
): Promise<readonly string[] | undefined> =>
    names === undefined ? undefined : Promise.all(names.map((name) => targetNamed(actors, conversationId, name, signal, appearMs)));
