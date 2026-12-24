import { type ComputedRef, inject, type InjectionKey } from "vue";
import { useTier } from "../../../client/sandbox/useTier";

// WHO MAY SAY YES TO A PAYMENT OR A CARD PURCHASE: the sandbox's owner alone, since the account that pays is theirs. Both
// cards in a chat ask here while they set up; a suite provides its own answer rather than replacing the tier's module.

/** Whether the person looking may approve a payment or a card purchase: their tier's answer, unless a suite provides its own. */
export const CARD_APPROVER: InjectionKey<ComputedRef<boolean>> = Symbol(`cardApprover`);

/** The answer for the view setting up now. */
export const useCardApprover = (): ComputedRef<boolean> => inject(CARD_APPROVER, () => useTier().isOwner, true);
