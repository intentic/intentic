import type { AccountFix, AccountState } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { reopensAtOf } from "@intentic/sandbox-contract/models/plan-pools";
import { t } from "@intentic/ui/i18n";

// An exhausted allowance without a clock is still exhausted. A timed hold is not a block: the press books for its reopen,
// with sending now one press away (composerIntent.ts waitsForReopen). Unknown readings remain usable, just as the
// daemon's serviceability rule says. A block is a reading to warn of, never a reason to refuse a press: readings lag the
// provider, which has the last word (composerIntent.ts accountCautionOf).
export type SendBlock = AccountFix | `spent`;
export const sendBlockOf = (state: AccountState | undefined): SendBlock | undefined => {
    if (state === undefined || state.kind === `ready` || state.kind === `unknown`) {
        return undefined;
    }
    if (reopensAtOf(state) !== undefined) {
        return undefined;
    }
    return state.kind === `spent` ? `spent` : state.fix;
};

export const sendBlockLine = (block: SendBlock): string => t(`chat.sendAvailability.${block}`);
export const sendBlockTitle = (block: SendBlock): string => t(`chat.sendAvailability.${block}Title`);
