import type { SandboxDomainAnswer, SandboxSummary } from "@intentic/api-contract";
import { t } from "@intentic/ui/i18n";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, inject, type InjectionKey, type Ref, watch } from "vue";
import { sandboxRaw } from "../../../../client/sandbox/sandboxRaw";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { apiClient } from "../../../../lib/useApi";
import { useOperation } from "../../../../workbench/operations/operations";

// The open sandbox's own domain as its owner sets it (api-contract sandbox-domain.ts). The platform does the work: it
// looks for the DNS records every minute and orders the certificate once they are there. What this adds is the last
// step, since a sandbox hears of its domain when it checks in with the platform: that is hourly, so once the
// certificate is issued the sandbox is asked to check in now.

const POLL_MS = 5_000;

const ownDomainKey = (sandboxId: string): readonly string[] => [`sandbox`, `domain`, sandboxId];

// What it acts through: the platform's routes, the open sandbox's row, and the sandbox itself.
export interface DomainDoors {
    readonly platform: Pick<(typeof apiClient)[`sandboxDomain`], `get` | `set` | `check` | `remove`>;
    readonly active: Readonly<Ref<Pick<SandboxSummary, `id` | `tier`> | undefined>>;
    readonly refresh: () => Promise<unknown>;
    readonly relink: () => Promise<unknown>;
}
// `Symbol.for`: survives a hot reload of this module.
export const DOMAIN_DOORS: InjectionKey<DomainDoors> = Symbol.for(`intentic.domain-doors`);
const openDoors = (): DomainDoors => {
    const { active, refresh } = useSandbox();
    return { platform: apiClient.sandboxDomain, active, refresh, relink: () => sandboxRaw(`POST /platform/relink`, { input: {} }) };
};

export function useOwnDomain() {
    const queryClient = useQueryClient();
    const { platform, active, refresh, relink } = inject(DOMAIN_DOORS, openDoors, true);
    // The open sandbox's, for its owner: undefined for a reader it is not offered to.
    const sandboxId = (): string | undefined => (active.value?.tier === `owner` ? active.value.id : undefined);
    const query = useQuery({
        queryKey: computed(() => ownDomainKey(sandboxId() ?? ``)),
        queryFn: async (): Promise<SandboxDomainAnswer> => platform.get({ sandboxId: sandboxId() ?? `` }),
        enabled: computed(() => sandboxId() !== undefined),
        // An older platform has no such route, and the row is then not drawn.
        retry: false,
        // allow(product-polling): DNS and the certificate move on the platform, which pushes nothing to a page; only until the domain is live
        refetchInterval: ({ state }) =>
            state.data?.domain !== undefined && state.data.domain !== null && state.data.domain.state !== `live` ? POLL_MS : false,
    });
    const answer = computed(() => query.data.value);
    const domain = computed(() => answer.value?.domain ?? undefined);

    // The sandbox checks in with the platform now, and what it is told decides the addresses this page shows.
    const checkIn = async (id: string): Promise<void> => {
        // allow(silent-catch): a sandbox that does not answer now hears it on its next hourly check-in.
        await relink().catch(() => undefined);
        await Promise.all([queryClient.invalidateQueries({ queryKey: ownDomainKey(id) }), refresh()]);
    };
    watch(
        () => (domain.value?.state === `sandbox` && answer.value?.supported === true ? sandboxId() : undefined),
        (id) => {
            if (id !== undefined) {
                void checkIn(id);
            }
        },
        { immediate: true },
    );

    const saving = useOperation(`overview/domain/set`);
    const checking = useOperation(`overview/domain/check`);
    const removing = useOperation(`overview/domain/remove`);
    const keep = (id: string, next: SandboxDomainAnswer): void => {
        queryClient.setQueryData(ownDomainKey(id), next);
    };

    const save = async (name: string): Promise<void> => {
        const id = sandboxId();
        if (id !== undefined) {
            const words = { what: t(`sandbox.ownDomain.saving`), failed: t(`sandbox.ownDomain.couldntSave`) };
            await saving.run({ ...words, quiet: true, task: async () => keep(id, await platform.set({ sandboxId: id, domain: name })) });
        }
    };
    const check = async (): Promise<void> => {
        const id = sandboxId();
        if (id !== undefined) {
            const words = { what: t(`sandbox.ownDomain.checking`), failed: t(`sandbox.ownDomain.couldntCheck`) };
            await checking.run({ ...words, quiet: true, task: async () => keep(id, await platform.check({ sandboxId: id })) });
        }
    };
    // Answers whether it is gone.
    const remove = async (): Promise<boolean> => {
        const id = sandboxId();
        if (id === undefined) {
            return false;
        }
        const ended = await removing.run({
            what: t(`sandbox.ownDomain.removing`),
            failed: t(`sandbox.ownDomain.couldntRemove`),
            quiet: true,
            task: async () => {
                keep(id, await platform.remove({ sandboxId: id }));
                void checkIn(id);
            },
        });
        return ended?.state === `done`;
    };

    return { answer, domain, saving, checking, removing, save, check, remove };
}
