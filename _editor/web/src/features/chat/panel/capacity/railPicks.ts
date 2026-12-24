import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { t } from "@intentic/ui/i18n";
import { computed, type ComputedRef } from "vue";
import { useTier } from "../../../../client/sandbox/useTier";
import { modelWith, pickSignIn, servingSignIn, type SignIn, signInLock } from "../../../../models/conversations/accounts/signInPick";
import { parentCardOf, writesTo } from "../../../../models/conversations/panel/subagentView";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import { agentById } from "../../../../models/fleet/useAgents-fleet";
import { useDriveRefusal } from "../../session/driveRefusal";
import type { CapacityRow } from "./chatCapacity";

/** What a press on a row of Usage left does for the chat beside it. */
export interface RowPress {
    // Why it waits, in words; undefined when the press goes through.
    readonly locked: string | undefined;
    // What the press changes besides the account: the model, where the row is another provider's.
    readonly note: string | undefined;
}

/**
 * Usage left as a list to pick from: the row the chat beside it runs on, and a press on any other that puts its next turn
 * there, on the picker's own selection (signInPick.ts). No press at all where that chat has no composer of the reader's to
 * pick for: another sandbox's (its accounts are not these), one they may only read, a guest's, a subagent its parent directs.
 */
export const useRailPicks = (conversation: () => Conversation | undefined) => {
    const { isGuest } = useTier();
    const readOnly = useDriveRefusal(() => conversation()?.conversationId ?? ``);
    const mine: ComputedRef<SignIn | undefined> = computed(() => {
        const chat = conversation();
        return chat === undefined ? undefined : servingSignIn(chat);
    });
    const picking = computed((): Conversation | undefined => {
        const chat = conversation();
        if (chat === undefined || chat.box.value !== undefined || isGuest.value || readOnly.value !== undefined) {
            return undefined;
        }
        return parentCardOf(agentById(chat.conversationId), agentById) !== undefined && !writesTo(chat) ? undefined : chat;
    });
    const signInOf = (provider: AgentProvider, row: CapacityRow): SignIn => ({ provider, account: row.account });
    return {
        mine,
        pressOf: (provider: AgentProvider, row: CapacityRow): RowPress | undefined => {
            const chat = picking.value;
            if (chat === undefined) {
                return undefined;
            }
            // The row the chat is already on has nothing to wait for and nothing to change.
            if (row.mine) {
                return { locked: undefined, note: undefined };
            }
            const signIn = signInOf(provider, row);
            const locked = signInLock(chat, signIn);
            const model = locked === undefined ? modelWith(chat, signIn) : undefined;
            return { locked, note: model === undefined ? undefined : t(`chat.chatCapacityRail.switchesTo`, { model }) };
        },
        pick: (provider: AgentProvider, row: CapacityRow): void => {
            if (picking.value !== undefined && !row.mine) {
                void pickSignIn(picking.value, signInOf(provider, row));
            }
        },
    };
};
