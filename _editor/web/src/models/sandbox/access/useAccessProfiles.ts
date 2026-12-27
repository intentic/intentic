import {
    type AccessProfile,
    AccessProfileConflictSchema,
    type AccessProfileEntry,
    type AccessProfileSaved,
    AccessProfileSchema,
} from "@intentic/sandbox-contract/schemas/access-profiles";
import { useMutation, useQueryClient } from "@tanstack/vue-query";
import { computed } from "vue";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { useTier } from "../../../client/sandbox/useTier";
import { useAccess } from "../../../client/sandbox/access/useAccess";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { apiClient } from "../../../lib/useApi";
import { sharedRead } from "../../../lib/queries/sharedRead";
import { rpcKey, SANDBOX_MEMBERS } from "../../../lib/queryKeys";
import { writeOnRevision } from "../../../workbench/autosave/revisionWrite";

// The access profiles, read and written: shared by Access ▸ Shared access, a role's Access tab, the map and the pickers that
// badge a role by the profiles holding it, so it sits beside the other sandbox models rather than inside one feature.

/** A change to one: what it is to be, and the entry it was made from, which a new one has none of. */
export interface AccessProfileChange {
    readonly next: AccessProfile;
    readonly from?: AccessProfileEntry | undefined;
}

// The answers alone, without what the list says of an access beside them (who holds it, whose it is, its revision).
const answersOf = (entry: AccessProfile): AccessProfile => AccessProfileSchema.parse(entry);

// Written over the entry the change was made from; where that moved since, the change is moved onto how it now stands and
// written once more (workbench/autosave/revisionWrite.ts), so nobody's edit takes back somebody else's.
const write = async ({ next, from }: AccessProfileChange): Promise<AccessProfileSaved> => {
    let answer: AccessProfileSaved | undefined;
    const made = answersOf(next);
    await writeOnRevision(made, { base: from === undefined ? made : answersOf(from), revision: from?.revision }, {
        conflict: AccessProfileConflictSchema,
        draftOf: answersOf,
        send: async (profile, revision) => {
            answer = await sandboxRpc.accessProfiles.save(revision === undefined ? profile : { ...profile, revision });
            return { base: profile, revision: answer.revision };
        },
    });
    if (answer === undefined) {
        throw new Error(`accessProfiles.save`);
    }
    return answer;
};

export function useAccessProfiles() {
    const cache = useQueryClient();
    const { canShip } = useTier();
    const { holds } = useAccess();
    const { activeSandboxId } = useSandbox();
    // A maintainer reads them to point a service at one; whoever runs people and access to hand them out.
    const available = computed(() => (canShip.value || holds(`people`)) && supportsRoute(`accessProfiles.list`));
    const { query, loaded } = useSandboxQuery({ ...rpcQuery(`accessProfiles.list`), enabled: available });
    const invalidate = async (): Promise<void> => {
        await Promise.all([
            cache.invalidateQueries({ queryKey: rpcKey(`accessProfiles.list`) }),
            cache.invalidateQueries({ queryKey: SANDBOX_MEMBERS.of() }),
        ]);
    };
    const save = useMutation({
        mutationFn: async (change: AccessProfileChange) => {
            if (!supportsRoute(`accessProfiles.save`)) {
                throw new Error(`accessProfiles.save`);
            }
            const sandboxId = activeSandboxId.value;
            if (sandboxId === undefined) {
                throw new Error(`sandboxId`);
            }
            // Read the platform before writing: the daemon rewrites the roster on save.
            const recorded = await apiClient.invite.list({ sandboxId });
            const answer = await write(change);
            try {
                const changes = answer.holders.filter(
                    (holder) => recorded.members.find((member) => member.email.toLowerCase() === holder.email.toLowerCase())?.tier !== holder.tier,
                );
                const results = await Promise.allSettled(
                    changes.map((holder) => apiClient.invite.setTier({ sandboxId, email: holder.email, tier: holder.tier })),
                );
                const failed = results.find((result) => result.status === `rejected`);
                if (failed?.status === `rejected`) {
                    throw failed.reason;
                }
            } finally {
                await invalidate();
            }
            return answer;
        },
    });
    // Which one holds a role: that one and no other of the sandbox's own, or none, in one write.
    const hold = useMutation({
        mutationFn: (held: { readonly role: string; readonly profile: string | undefined }) => {
            if (!supportsRoute(`accessProfiles.hold`)) {
                throw new Error(`accessProfiles.hold`);
            }
            return sandboxRpc.accessProfiles.hold(held);
        },
        onSuccess: invalidate,
    });
    const remove = useMutation({
        mutationFn: (id: string) => {
            if (!supportsRoute(`accessProfiles.remove`)) {
                throw new Error(`accessProfiles.remove`);
            }
            return sandboxRpc.accessProfiles.remove({ id });
        },
        onSuccess: invalidate,
    });
    return { available, loaded, query, profiles: computed(() => query.data.value?.profiles ?? []), save, hold, remove };
}

/** The profiles alone, read once between every row that says who holds what. */
export const useProfileList = sharedRead(() => useAccessProfiles().profiles);
