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

/**
 * What puts this window on the account a stopped turn moved to, handed to whatever follows that turn: run as it opens here
 * and once more after, for a turn that is over already or that another attach drew first, and only the first run counts.
 * `went` is how the turn went on (a held one ran again, or the session carried on), and `cut` drops the session a fresh
 * move leaves.
 */
export const takenAsItOpens = (host: TurnHost, { account, carry, handoff }: HeldMove, went: `rerun` | `sent`, cut: () => void): (() => void) => {
    const left = host.session.value;
    // A trimmed copy is cut from the session, so only a summary (or a fresh move) starts the conversation over.
    const keepsSession = handoff === undefined ? carry : handoff !== `summary`;
    let taken = false;
    return () => {
        if (taken) {
            return;
        }
        taken = true;
        host.selection.apply({ kind: `accountMoved`, account });
        // A session a frame bound meanwhile is the moved turn's own, not the one it left.
        if (!keepsSession && host.session.value === left) {
            cut();
        }
        host.selection.apply({ kind: went });
    };
};

/**
 * compat(daemon<1.471.0): has a sandbox that names no offer move the held turn and re-run it (`switchAccount`), then
 * follows it here. A later one takes the move with the press itself (TurnClient.carryOn).
 */
export const moveHeldTurn = async (turn: Pick<TurnClient, "reattach">, host: TurnHost, move: HeldMove, cut: () => void): Promise<void> => {
    const { account, carry, handoff } = move;
    const take = takenAsItOpens(host, move, `rerun`, cut);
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
    await turn.reattach(undefined, take);
    take();
};
