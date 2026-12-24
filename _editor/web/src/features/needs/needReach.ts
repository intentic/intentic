import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import { computed } from "vue";
import { useAccess } from "../../client/sandbox/access/useAccess";
import { useSandboxSession } from "../../client/session/sandboxSession";

// WHETHER THE READER MAY ANSWER A NEED, and who it waits on when they may not. Answering is a maintainer's (the
// `needs.answer` floor), so anyone below reads the need without its answers and is told who it waits on rather than
// "you". A release is the exception: the people its gate names answer it, whatever their tier. A stack's secrets are the
// other: whoever holds the Secrets right answers those, and nothing else (`needs.contract.ts`). A payment or a card
// purchase the guardrails queued is the owner's alone, as its card was (needs/queued/queued-need.ts `mayAnswer`).

/** Who answers a need the reader may not, as the words name them. */
export type NeedWaiter = `owner` | `maintainer`;

export interface NeedReach {
    /** Whether the reader may answer this need. */
    readonly mayAnswer: (need: Need) => boolean;
    /** Who answers a need the reader may not. */
    readonly waiter: (need: Need) => NeedWaiter;
}

// A payment from the sandbox's wallet, or a card made on the owner's account, queued for the owner: nobody else answers it.
const ownersAlone = (need: Need): boolean =>
    need.subject.kind === `queued` && (need.subject.call.gate === `payment` || need.subject.call.gate === `card`);

export const useNeedReach = (): NeedReach => {
    const access = useAccess();
    const { presentedEmail } = useSandboxSession();
    // Until the reader's access is known nothing is refused, as before: the daemon still decides.
    const answers = computed(() => !access.known.value || access.can(`needs.answer`));
    const operates = computed(() => access.tier.value === undefined || tierAtLeast(access.tier.value, `maintainer`));
    const tierWaiter = computed((): NeedWaiter => {
        const reason = access.refusal(`needs.answer`);
        return reason?.kind === `tier` && reason.floor === `owner` ? `owner` : `maintainer`;
    });
    return {
        mayAnswer: (need) => {
            if (ownersAlone(need)) {
                return answers.value && (access.tier.value === undefined || access.tier.value === `owner`);
            }
            if (need.subject.kind !== `release`) {
                return answers.value && (operates.value || need.subject.kind === `deploy`);
            }
            // A courtesy only: the daemon checks the verified identity against the gate, yes or no.
            const me = presentedEmail.value?.toLowerCase();
            return me === undefined || need.subject.approvers.some((approver) => approver.toLowerCase() === me);
        },
        waiter: (need) => (ownersAlone(need) ? `owner` : tierWaiter.value),
    };
};
