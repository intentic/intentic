import type { StandingGrant, StandingGrants } from "@intentic/sandbox-contract/schemas/standing-grants";
import { useMutation, useQueryClient } from "@tanstack/vue-query";
import { computed, type MaybeRefOrGetter, toValue } from "vue";
import { rpcKey, rpcPrefix } from "../../../lib/queryKeys";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";

// The yeses still standing (the daemon's grants/grants.ts), newest first. Refreshed with the needs push, since most are the
// answer to a need; with the `grants` runtime push, for a yes a card wrote mid-turn or a purge took (both bound in
// lib/queryKeys.ts, applied by the live events handler); and after a take-back.

const standingGrantsKey = rpcKey(`needs.grants`);

// `StandingGrants.grants` ships after v1.480.0, in a release not yet tagged to name here: an older sandbox lists each kind
// apart. Read as the yeses they are, they are taken back by what they name, which such a sandbox goes by.
const yesesOf = ({ grants, conversations, ownerWide, stacks = [] }: StandingGrants): readonly StandingGrant[] => {
    if (grants !== undefined) {
        return grants;
    }
    const yes = (grant: Omit<StandingGrant, "id">): StandingGrant => ({
        ...grant,
        id: JSON.stringify([grant.conversationId, grant.kind, grant.capability, grant.what, grant.repo, grant.stack, grant.device]),
    });
    return [
        ...conversations.flatMap(({ conversationId, by, updatedAt = 0, ...held }) => {
            const own = (kind: string, what = ``, more: Partial<StandingGrant> = {}): StandingGrant => yes({ conversationId, kind, what, by, at: updatedAt, ...more });
            return [
                ...(held.autoApprove ? [own(`auto-approve`)] : []),
                ...(held.everything ? [own(`everything`)] : []),
                ...(held.installs ? [own(`install`)] : []),
                ...held.secrets.map((what) => own(`secret`, what)),
                ...held.tools.map((what) => own(`tool`, what)),
                ...held.rules.map(({ capability, rule, said }) => own(`rule`, rule, { capability, said })),
                ...held.releases.map(({ subject, approvedBy, at }) => own(`release`, subject, { by: approvedBy, at })),
            ];
        }),
        ...ownerWide.map(({ at, by, ...held }) => {
            if (held.kind === `command-policy`) {
                return yes({ kind: held.kind, what: held.line, at, by });
            }
            return held.kind === `hook-set`
                ? yes({ kind: held.kind, what: held.digest, covers: held.hooks, at, by })
                : yes({ kind: held.kind, what: held.id, covers: held.powers, at, by });
        }),
        ...stacks.map(({ repo, stack, device, secrets, grantedAt, grantedBy }) =>
            yes({ kind: `stack`, repo, stack, device, covers: secrets, at: Date.parse(grantedAt), by: grantedBy }),
        ),
    ];
};

export interface StandingConversation {
    readonly conversationId: string;
    readonly yeses: readonly StandingGrant[];
}

// `enabled` holds the read for a reader the daemon refuses it to (below maintainer), for a caller drawn whoever reads.
export function useStandingGrants(enabled: MaybeRefOrGetter<boolean> = true) {
    const queryClient = useQueryClient();
    const { query, error, loaded } = useSandboxQuery({
        queryKey: standingGrantsKey,
        queryFn: () => sandboxRpc.needs.grants(),
        enabled: computed(() => toValue(enabled)),
    });
    const yeses = computed(() => (query.data.value === undefined ? [] : yesesOf(query.data.value)));
    // By conversation, the one allowed something last first.
    const conversations = computed(() =>
        [...Map.groupBy(yeses.value, (yes) => yes.conversationId)].flatMap(([conversationId, own]): StandingConversation[] =>
            conversationId === undefined ? [] : [{ conversationId, yeses: own }],
        ),
    );
    // The yeses that name no conversation; a managed stack's apart, as the pages that count them read it.
    const ownerWide = computed(() => yeses.value.filter((yes) => yes.conversationId === undefined && yes.kind !== `stack`));
    const stacks = computed(() => yeses.value.filter((yes) => yes.kind === `stack`));
    // Whether some of what was allowed could not be read, and so does not stand.
    const unreadable = computed(() => query.data.value?.unreadable ?? []);
    const revoke = useMutation({
        mutationFn: (yes: StandingGrant) => sandboxRpc.needs.revokeGrant(yes),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: rpcPrefix(`needs.grants`) }),
    });
    return { conversations, error, loaded, ownerWide, revoke, stacks, unreadable };
}
