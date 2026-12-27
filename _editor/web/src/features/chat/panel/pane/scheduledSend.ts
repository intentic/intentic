import { bindingWindow, windowPeriod } from "@intentic/sandbox-contract/models/plan-pools";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import type { LimitResetClaim } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { computed, type ComputedRef, type Ref, ref, watch } from "vue";
import { awayAt, whenAnswering } from "../../../../client/sandbox/wake/sandboxAway";
import { useAgents } from "../../../../models/fleet/useAgents";
import { useSandboxSettings } from "../../../../models/sandbox/useSandboxSettings";
import { effectivePolicy, sandboxPolicy } from "../../../../models/conversations/endings/turnBreak";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import { fallbackAccount, fallbackLabel } from "../../session/limitFallback";
import { askLimitReset, claimAndPick, limitResetFor, limitResetKey, limitResetNote, limitResetRun } from "../../session/limitReset";
import { usageStatusFor } from "../../../../models/providers/usage/usageStatus";
import { useOperation } from "../../../../workbench/operations/operations";

// The scheduled send's two halves outside the ladder: arming the conversation's limit answer, and the ways to skip the
// wait altogether (another account with room, the provider's weekly reset of the five-hour window). The same readings
// the limit card offers after a refusal (ChatContinueStrip), offered before one instead. The other account is offered
// beside a Send anyway too (an account switched off, or spent with no reopen named): the chat stays on the account it is
// marked as on (runServing.ts), so moving it is always a press of the reader's.

// How long a chat's first message may take to register it before the answer is written anyway (and refused, if not).
const REGISTER_WAIT_MS = 10_000;

/** This conversation's limit answer as the composer reads and writes it (useLimitResend). */
export interface LimitResend {
    /** Sets a chat's answer to `resend`, unless something already arms it. */
    readonly arm: (chat: Conversation) => Promise<void>;
    /** Whether the answer already sends a held turn again by itself (`resend`, or `move`, which implies it). */
    readonly armed: Readonly<Ref<boolean>>;
}

/**
 * Sets this conversation's limit answer to `resend` unless it already arms something (`move` implies the appointment),
 * writing it as a clear-to-inherit when the sandbox-wide answer already says `resend`. "Stay on" by design: the reader
 * has just said what this chat should do at the wall, and the limit card shows the answer and switches it back. `armed`
 * reads the same answer through the same fold, so the composer knows when its press would have nothing left to set.
 */
export const useLimitResend = (conversation: () => Conversation): LimitResend => {
    const { agentById, setBreakPolicy } = useAgents();
    const { settings } = useSandboxSettings();
    // A chat's first message is what registers it, so the write waits for the entry rather than naming an unknown id.
    const registered = (id: string): Promise<void> =>
        new Promise((resolve) => {
            if (agentById(id) !== undefined) {
                resolve();
                return;
            }
            const timer = setTimeout(done, REGISTER_WAIT_MS);
            const stop = watch(
                () => agentById(id) !== undefined,
                (known) => known && done(),
            );
            function done(): void {
                clearTimeout(timer);
                stop();
                resolve();
            }
        });
    const arm = async (chat: Conversation): Promise<void> => {
        const id = chat.conversationId;
        const box = chat.box.value;
        if (awayAt(box)) {
            await whenAnswering(() => chat.box.value);
        }
        // The browser moved to another sandbox while this waited, whose chats are not this one's.
        if (chat.box.value !== box) {
            return;
        }
        await registered(id);
        if (effectivePolicy(`limit`, agentById(id), settings.value) !== `wait`) {
            return;
        }
        await setBreakPolicy(id, `limit`, sandboxPolicy(`limit`, settings.value) === `resend` ? null : `resend`);
    };
    return { arm, armed: computed(() => effectivePolicy(`limit`, agentById(conversation().conversationId), settings.value) !== `wait`) };
};

export interface ScheduledWaysHost {
    readonly conversation: () => Conversation;
    // Whether the press waits for the spent account's reopen (composerIntent.ts waitsForReopen): a send, or an armed edit.
    readonly waits: ComputedRef<boolean>;
    // Whether the press goes past a reading with nothing to wait for (composerIntent.ts sendAnyway).
    readonly anyway: ComputedRef<boolean>;
    readonly serving: ComputedRef<string | undefined>;
    readonly accounts: ComputedRef<readonly OauthAccount[]>;
    // The composer's press; `now` skips the scheduling, since each way here has just made room itself.
    readonly submit: (options?: { readonly now?: boolean }) => void;
    // The menu the ways are listed in (the send's caret, ChatPane), closed by a way that sent.
    readonly open: Ref<boolean>;
}

// A claim that leaves the window open to send into: reset now, or reopened already.
const opens = (claim: LimitResetClaim): boolean => claim.result === `reset` || claim.result === `not_limited`;

export const useScheduledWays = (host: ScheduledWaysHost) => {
    const scheduled = host.waits;
    const model = computed(() => {
        const id = host.conversation().selection.model.value;
        return id === `` ? undefined : { id };
    });

    // Another connected account with room for this model, by the same pick the daemon's own limit move makes.
    const fallback = computed(() =>
        scheduled.value || host.anyway.value
            ? fallbackAccount(host.conversation().selection.provider.value, host.serving.value, host.accounts.value, model.value)
            : undefined,
    );

    // The provider's weekly reset reopens only the five-hour window: offered only when that is the pool in the way, and
    // only once the provider itself says yes (never inferred from a full meter). Asked once per account, when the button
    // turns into a schedule: the endpoint rate-limits hard.
    const resetAccount = computed(() => {
        const id = host.serving.value;
        if (!scheduled.value || id === undefined) {
            return undefined;
        }
        const window = bindingWindow(usageStatusFor(host.conversation().selection.provider.value, id, model.value), model.value);
        return window !== undefined && windowPeriod(window)?.seconds === 5 * 3_600 ? id : undefined;
    });
    watch(resetAccount, (id) => void askLimitReset(id, host.conversation().box.value), { immediate: true });
    const canReset = computed(() => resetAccount.value !== undefined && limitResetFor(resetAccount.value)?.available === true);

    const { open } = host;
    // The claim runs on the ledger under the account's one key (limitResetKey), the stopped turn's card's too: a claim
    // either surface has out is seen by the other, and by this caret in another pane, so none presses a second.
    const reset = useOperation<LimitResetClaim>(() => limitResetKey(resetAccount.value));
    const resetting = reset.busy;
    // Why the last reset didn't open the window, until the reader tries something else.
    const note = ref<string>();
    watch(scheduled, () => {
        note.value = undefined;
    });

    // Moves the chat to that account the way the picker would, then sends at once: nothing is spent there to wait on.
    const sendOnFallback = (): void => {
        const target = fallback.value;
        if (target === undefined) {
            return;
        }
        open.value = false;
        host.conversation().selection.apply({ kind: `selectAccount`, account: target.id });
        host.submit({ now: true });
    };

    // Spends the week's reset, then sends at once; anything short of a reset leaves the draft and says why. `not_limited`
    // means the window already reopened, which is a reason to send, not to stop. The send is the claim's own work, inside
    // the run, so it goes even if the chat is switched away while the claim is out (limitResetRun says why).
    const resetAndSend = async (): Promise<void> => {
        const id = resetAccount.value;
        if (id === undefined || resetting.value) {
            return;
        }
        note.value = undefined;
        const chat = host.conversation();
        const ended = await reset.run(
            limitResetRun(async () => {
                const claim = await claimAndPick(chat.selection, id, chat.box.value);
                if (opens(claim)) {
                    host.submit({ now: true });
                }
                return claim;
            }),
        );
        // What is left is this menu's: closed behind a send, or saying why nothing went. A run already out answers nothing.
        const claim = ended?.state === `done` ? ended.value : undefined;
        if (claim !== undefined && opens(claim)) {
            open.value = false;
        } else if (claim !== undefined) {
            note.value = limitResetNote(claim);
        }
    };

    return {
        fallbackName: computed(() => (fallback.value === undefined ? undefined : fallbackLabel(fallback.value))),
        canReset,
        resetting,
        note,
        sendOnFallback,
        resetAndSend,
    };
};
