import type { LimitResetClaim, LimitResetStatus } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { ref } from "vue";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { t } from "@intentic/ui/i18n";
import type { ComposerSelection } from "../../../models/conversations/session/composerSelection";
import type { Conversation } from "../../../models/conversations/session/conversation";
import type { PressedOn } from "../../../models/conversations/endings/pickUp";
import type { RunOptions } from "../../../workbench/operations/operations";
import type { NoticeModel } from "@intentic/ui/async";

// Client side of the session-limit reset: the provider can reopen a spent five-hour window once a week per account
// without touching the weekly allowance. Asked once per account, never on a timer — the endpoint rate-limits hard.
// A failed ask is not cached, so the next strip for that account tries again.

// allow(module-state): the provider's answer per account id, a uuid no two sandboxes share; asked once per page, since the endpoint rate-limits hard
const answers = ref(new Map<string, LimitResetStatus>());
// One in-flight request per account; cleared on settle so a retry after a failure isn't joined to a dead one.
const asking = new Map<string, Promise<void>>();

/** What the provider said about this account, or undefined while nobody has asked or the ask failed. */
export const limitResetFor = (account: string | undefined): LimitResetStatus | undefined =>
    account === undefined ? undefined : answers.value.get(account);

// Asks once per account; `at` targets the conversation's own sandbox, since another box wouldn't hold this account.
// Returns the in-flight promise so a caller can tell "not cached" from "still asking" without polling.
export const askLimitReset = async (account: string | undefined, at?: string): Promise<void> => {
    if (account === undefined || answers.value.has(account)) {
        return;
    }
    const joined = asking.get(account);
    if (joined !== undefined) {
        return joined;
    }
    const request = sandboxRpc.usage
        .limitReset({ account }, { context: { at } })
        .then((status) => {
            answers.value.set(account, status);
        })
        .catch(() => {
            // Left unanswered on purpose: an unreachable daemon must not become a durable "no".
        })
        .finally(() => {
            asking.delete(account);
        });
    asking.set(account, request);
    return request;
};

// Marks results that proved nothing, so a network or server error leaves the cached offer up for retry.
const RETRYABLE = new Set([`unavailable`, `error`]);

export const claimLimitReset = async (account: string, at?: string): Promise<LimitResetClaim> => {
    const claim = await sandboxRpc.usage
        .claimLimitReset({ account }, { context: { at } })
        // A refusal is the daemon's answer and says why; only a call that got no answer at all is "didn't answer".
        .catch(
            (error: unknown): LimitResetClaim => ({
                result: `error`,
                detail: error instanceof SandboxHttpError ? error.message : t(`chat.limitReset.sandboxDidntAnswer`),
            }),
        );
    if (!RETRYABLE.has(claim.result)) {
        answers.value.delete(account);
    }
    return claim;
};

// A claim that left the window open picks the account by hand (turnRequest.ts pickedByHand), so what is sent next goes on
// the account just reset rather than wherever the daemon's records would move it: they read it spent until the claim.
export const claimAndPick = async (selection: Pick<ComposerSelection, "apply">, account: string, at?: string): Promise<LimitResetClaim> => {
    const claim = await claimLimitReset(account, at);
    if (claim.result === `reset` || claim.result === `not_limited`) {
        selection.apply({ kind: `selectAccount`, account });
    }
    return claim;
};

/**
 * The operations-ledger key a claim on `account` runs under. One key per account, whichever surface presses it (the
 * stopped turn's card, the send caret's "reset and send"), so a press anywhere sees a claim already out and cannot spend
 * a second: the grant is once a week and the endpoint rate-limits hard.
 */
export const limitResetKey = (account: string | undefined): string => `chat/limit-reset/${account ?? ``}`;

// A claim as the ledger runs it, the same words on every surface. `task` is the claim and whatever it was pressed for:
// that follow-up belongs inside the task, never after the view's own await, since the claim is a round trip to the
// provider and the chat can be switched away meanwhile (panes are keyed by conversation), which unmounts the view and
// drops whatever it would still have done: the week's reset spent, and the turn it was claimed for never going.
export const limitResetRun = (task: () => Promise<LimitResetClaim>): RunOptions<LimitResetClaim, NoticeModel> => ({
    what: t(`chat.limitReset.resetting`),
    // A claim answers rather than throws (claimLimitReset); a refusal is its own line, said on the receipt too.
    failed: t(`chat.limitReset.failed`),
    done: (claim) => (claim.result === `reset` ? t(`chat.limitReset.resetDone`) : limitResetNote(claim)),
    task,
});

/**
 * The stopped turn's reset press, whole: the claim, then, once the window reopened, the turn continued on the
 * conversation itself (TurnClient.continueTurn) rather than through the pressing card, which may be gone by then.
 * `from` is the pick-up the press was made on, taken while the card still showed it. Only a `reset` continues: anything
 * else is an answer about the account the card says instead.
 */
export const claimAndContinue = async (chat: Pick<Conversation, "selection" | "box" | "turn">, account: string, from: PressedOn): Promise<LimitResetClaim> => {
    const claim = await claimAndPick(chat.selection, account, chat.box.value);
    if (claim.result === `reset`) {
        // Not awaited: the continue follows the turn it starts for as long as that runs, and the claim is over now.
        void chat.turn.continueTurn({}, from);
    }
    return claim;
};

// One line of feedback per claim result, for someone who just pressed the button. `reset` returns none: the window
// is already open and the turn is going again.
export const limitResetNote = (claim: LimitResetClaim): string => {
    switch (claim.result) {
        case `reset`:
            return ``;
        case `already_used`:
            return t(`chat.limitReset.alreadyUsed`);
        case `not_limited`:
            return t(`chat.limitReset.notLimited`);
        case `ineligible`:
            return t(`chat.limitReset.ineligible`);
        default:
            return claim.detail ?? t(`chat.limitReset.failed`);
    }
};
