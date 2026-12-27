import { type Service, ServiceConflictSchema, type ServiceEntry, ServiceSchema } from "@intentic/sandbox-contract/schemas/services";
import { useMutation, useQueryClient } from "@tanstack/vue-query";
import { computed } from "vue";
import { rpcQuery } from "../../../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../../../client/sandbox/useSandboxQuery";
import { useTier } from "../../../../client/sandbox/useTier";
import { rpcKey } from "../../../../lib/queryKeys";
import { writeOnRevision } from "../../../../workbench/autosave/revisionWrite";

/** A change to one: what it is to be, and the entry it was made from, which a new one has none of. */
export interface ServiceChange {
    readonly next: Service;
    readonly from?: ServiceEntry | undefined;
}
const plain = (entry: Service): Service => ServiceSchema.parse(entry);

export function useServices() {
    const cache = useQueryClient();
    const { canShip } = useTier();
    const available = computed(() => canShip.value && supportsRoute(`services.list`));
    const { query, loaded } = useSandboxQuery({ ...rpcQuery(`services.list`), enabled: available });
    const invalidate = (): Promise<void> => cache.invalidateQueries({ queryKey: rpcKey(`services.list`) });
    const save = useMutation({
        // Moved onto how the bot now stands where it changed since it was read, as a shared access is (useAccessProfiles.ts).
        mutationFn: ({ next, from }: ServiceChange) => {
            if (!supportsRoute(`services.save`)) {
                throw new Error(`services.save`);
            }
            return writeOnRevision(plain(next), { base: plain(from ?? next), revision: from?.revision }, {
                conflict: ServiceConflictSchema,
                draftOf: plain,
                send: async (service, revision) => {
                    const saved = await sandboxRpc.services.save(revision === undefined ? service : { ...service, revision });
                    return { base: service, revision: saved.revision };
                },
            });
        },
        onSuccess: invalidate,
    });
    const remove = useMutation({
        mutationFn: (id: string) => {
            if (!supportsRoute(`services.remove`)) {
                throw new Error(`services.remove`);
            }
            return sandboxRpc.services.remove({ id });
        },
        onSuccess: invalidate,
    });
    const services = computed(() => query.data.value?.services ?? []);
    return {
        available,
        loaded,
        query,
        services,
        save,
        remove,
        labelOf: (id: string): string => services.value.find((service) => service.id === id)?.label ?? id,
    };
}
