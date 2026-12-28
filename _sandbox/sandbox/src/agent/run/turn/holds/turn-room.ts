import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { Services } from "../../../../composition.js";
import { liveRunOf } from "../../../../conversations/actor/conversation-holdings.js";
import { opt } from "../../../../opt.js";
import type { RoutedTurn } from "../../../../seams/turn-starter.js";
import type { Admission } from "../../../../workload/resource-budget.js";
import type { ErrorFrame } from "../../frames/classify-failure.js";
import { refusalFrame } from "../../frames/error-frames.js";
import { heldBeforeOpening, type Placement } from "../../placement/turn-placement.js";
import { replaceHeld } from "./handoff-way.js";

/* A TURN IS JUDGED FOR MEMORY BEFORE ITS WORKSPACE IS SET UP (2026-12-28). It was asked as the turn was planned, once its
   checkouts were cut, rebased and mounted: on a machine short of memory that took 54 to 90 seconds, all of them spent on
   a turn then turned away, and a summary hand-off had already been paid for. Now the first look is the refusal, and the
   setup starts only for a turn that has its room.

   Setup takes that long on a loaded machine, so the room is kept for it (AdmitRequest.forTurn) and the door is asked again
   as the turn is planned (turn-facts.ts), which takes what was kept and holds it from then. A person's turn is never
   refused there: it was let in, and turned away after its setup is what this stops. Work nobody waits on whose setup
   outlasted what was kept for it is judged again, and waits. */

type RoomDeps = Pick<Services, "conversations" | "resources">;

// The status line a turn waiting at the door for memory shows, up to ten minutes that read as a turn doing nothing before.
const ROOM_WAIT_STATUS = "memory-wait";

/**
 * Asks for the room a turn needs, before its workspace is set up (`setup`) or as it is planned (`plan`). Work nobody is
 * waiting on is held here until there is room, its chat saying so; a child the budget already admitted is not judged
 * again. A turn due at a moment (an automation's fire) waits until its own latest moment rather than the door's ten
 * minutes. One a person pressed to send goes now, with what room there is, whoever started it: they read what it risks on
 * the press, and a press that is refused for the same reason again reads as broken.
 */
export const admitTurn = async (services: RoomDeps, input: RoutedTurn, signal: AbortSignal | undefined, at: "setup" | "plan"): Promise<Admission> => {
    const asked = {
        workload: "agentRuntime",
        owner: input.conversationId,
        actor: input.actor,
        ...opt("dueAt", input.due?.at),
        ...opt("forTurn", at === "setup" ? true : undefined),
    } as const;
    // A press is a person waiting on it, on a turn nobody watched until then too.
    if (input.pressed === true) {
        return services.resources.admit({ ...asked, attended: true, goAhead: true });
    }
    if (input.unattended !== true) {
        return services.resources.admit({ ...asked, attended: true, ...opt("goAhead", at === "plan" ? true : undefined) });
    }
    const deadlineMs = input.due === undefined ? undefined : Math.max(0, input.due.latestAt - Date.now());
    const say = (text: string | null): void => liveRunOf(services.conversations, input.conversationId)?.push({ kind: "agent_status", key: ROOM_WAIT_STATUS, text });
    let waited = false;
    const onShort = (diagnosis: string): void => {
        waited = true;
        say(`Waiting for memory: ${diagnosis}. It starts by itself as soon as there is room.`);
    };
    try {
        return await services.resources.admit({ ...asked, attended: false, wait: { signal, onShort, ...opt("deadlineMs", deadlineMs) } });
    } finally {
        if (waited) {
            say(null);
        }
    }
};

// The refusal itself, then the turn's end: nothing of it runs, so there is nothing to plan, record or settle.
async function* refused(refusal: ErrorFrame): AsyncGenerator<AgentEvent> {
    yield refusal;
    yield { kind: "done" };
}

/**
 * A local placement whose turn is turned away for memory before anything is set up for it. One stopped while it waited
 * for room ends as any stopped turn does. What a turn was let in with and never used (its setup refused, or stopped) goes
 * back as it closes, rather than holding room for a minute and a half that nothing uses.
 */
export const roomBeforeSetup = (services: RoomDeps, input: RoutedTurn, signal: AbortSignal | undefined, placement: Placement): Placement => {
    const { conversationId } = input;
    const inner = heldBeforeOpening(
        placement,
        // oxlint-disable-next-line require-yield -- What it waits for is said on the turn's run (admitTurn), which this has no frame to add to.
        async function* (): AsyncGenerator<AgentEvent, ErrorFrame | undefined> {
            const admission = await admitTurn(services, input, signal, "setup");
            signal?.throwIfAborted();
            if (admission.verdict === "run") {
                return undefined;
            }
            // It takes the place of the turn the conversation held, as one refused while it was planned does: a person's words
            // go back to the queue with that turn set aside beside them (conversations/actor/turn-failure.ts onReturned).
            replaceHeld(services, input);
            const memory = admission.verdict === "refuse" ? admission.memory : undefined;
            return refusalFrame({ code: "sandbox-memory-low", message: admission.message, ...opt("memory", memory) }, input.unattended === true);
        },
        refused,
    );
    return {
        ...inner,
        close: async (failed) => {
            services.resources.release(conversationId);
            await inner.close(failed);
        },
    };
};
