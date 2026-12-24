import type { HandoffMode } from "@intentic/sandbox-contract/schemas/providers/handoff";
import { orRefusal, SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import type { TurnClient } from "../session/turnClient";
import type { TurnHost } from "../session/turnHost";

// Where a held turn goes, and how: `carry` keeps the session, and `handoff`, where the turn offers a choice, wins over it.
export interface HeldMove {
    readonly account: string;
    readonly carry: boolean;
    readonly handoff: HandoffMode | undefined;
}

/* THE WINDOW TAKES THE NEW ACCOUNT AS THE MOVED TURN OPENS HERE, never at the press (TurnClient.continueOn). The stopped
   turn's card stands until then, and read off the new account it named the next one along: "Move to" the account pressed
   became "Move to" a third for a moment, and its other presses swapped with it (2026-12-24). A move the daemon refuses
   leaves the chat on the account and session it still has. */

/** Has the daemon move the held turn and re-run it, then follows it here; `cut` drops the session a fresh move leaves. */
export const moveHeldTurn = async (turn: Pick<TurnClient, "reattach">, host: TurnHost, { account, carry, handoff }: HeldMove, cut: () => void): Promise<void> => {
    const left = host.session.value;
    const moved = await orRefusal(
        sandboxRpc.agent.switchAccount(
            { conversationId: host.conversationId, account, run: true, carry, ...(handoff === undefined ? {} : { handoff }) },
            { context: { at: host.box.value } },
        ),
    );
    if (moved instanceof SandboxHttpError) {
        host.error.value = moved.message;
        return;
    }
    // A trimmed copy is cut from the session, so only a summary (or a fresh move) starts the conversation over.
    const keepsSession = handoff === undefined ? carry : handoff !== `summary`;
    let taken = false;
    const take = (): void => {
        if (taken) {
            return;
        }
        taken = true;
        host.selection.apply({ kind: `accountMoved`, account });
        // A session a frame bound meanwhile is the moved turn's own, not the one it left.
        if (!keepsSession && host.session.value === left) {
            cut();
        }
        host.selection.apply({ kind: `rerun` });
    };
    await turn.reattach(undefined, take);
    // No turn opened here: it is over already, or another attach drew it first.
    take();
};
