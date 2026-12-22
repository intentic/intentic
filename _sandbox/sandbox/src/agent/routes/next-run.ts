import type { ConversationActors } from "../../conversations/actor/conversation-actors.js";
import type { HoldingsIndex, LiveRun } from "../../conversations/actor/conversation-holdings.js";
import { turnRunOf } from "../../conversations/actor/conversation-holdings.js";
import type { DomainEvents } from "../../seams/domain-events.js";

// The run a reader attaches to after one it watched end (AttachTurn.after). A conversation's queue sends its next
// message a moment after a turn settles, so a reader that asked at once would find nothing, and one that asked again on a
// timer would guess how long to wait. The start is an event here: the attach waits for it instead, and for the
// conversation's own events, which every turn makes as it begins.

/** How long an attach `after` a run waits for the next one to start before answering that nothing runs. Long enough for
 *  the queue's next send, a recovery or a wake to begin; short enough that a reader of a conversation going quiet hears
 *  so while it is still looking. */
const NEXT_RUN_WAIT_MS = 10_000;

/**
 * The conversation's run other than `after`: the one held now, else the first one held within `waitMs`. Undefined when
 * none starts in time, or the reader went away (`signal`).
 */
export const nextRunAfter = async (
    deps: { readonly conversations: Pick<HoldingsIndex, "holdings"> & Pick<ConversationActors, "observe">; readonly events: Pick<DomainEvents, "subscribe"> },
    conversationId: string,
    after: string,
    signal?: AbortSignal,
    { waitMs = NEXT_RUN_WAIT_MS }: { readonly waitMs?: number } = {},
): Promise<LiveRun | undefined> => {
    const newer = (): LiveRun | undefined => {
        const run = turnRunOf(deps.conversations, conversationId);
        return run === undefined || run.id === after ? undefined : run;
    };
    const now = newer();
    if (now !== undefined || signal?.aborted === true) {
        return now;
    }
    return new Promise<LiveRun | undefined>((resolve) => {
        const done = (run: LiveRun | undefined): void => {
            clearTimeout(deadline);
            unobserve();
            unsubscribe();
            signal?.removeEventListener("abort", gone);
            resolve(run);
        };
        const look = (): void => {
            const run = newer();
            if (run !== undefined) {
                done(run);
            }
        };
        const gone = (): void => done(undefined);
        const deadline = setTimeout(gone, waitMs);
        // Not every starter announces its run (a spawned child's turns from its parent start through `run`), but every
        // turn tells its conversation's actor it began, and its run is held from its claim (conversation-holdings.ts).
        // Until 2026-12-07 the wait looked again every 250 ms for those.
        const unobserve = deps.conversations.observe((id) => {
            if (id === conversationId) {
                look();
            }
        });
        // The run is held before its start is announced (turn-resume.ts), so the event finds it already there.
        const unsubscribe = deps.events.subscribe("run.started", (started) => {
            if (started.conversationId === conversationId) {
                look();
            }
        });
        signal?.addEventListener("abort", gone, { once: true });
    });
};

/** The run an attach opens on: the conversation's newest, or with `after` (a run the reader saw end) the next one. */
export const runToAttach = async (
    deps: Parameters<typeof nextRunAfter>[0],
    conversationId: string,
    after: string | undefined,
    signal?: AbortSignal,
): Promise<LiveRun | undefined> => (after === undefined ? turnRunOf(deps.conversations, conversationId) : nextRunAfter(deps, conversationId, after, signal));
