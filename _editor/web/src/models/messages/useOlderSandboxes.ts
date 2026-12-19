import type { InboundLinkTermsUpdate } from "@intentic/sandbox-contract/schemas/links";
import type { NoticeModel } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { computed, hasInjectionContext, inject, type InjectionKey, type MaybeRefOrGetter, toValue } from "vue";
import { sandboxRaw } from "../../client/sandbox/sandboxRaw";
import { activeSandboxScope, type SandboxScope, useSandboxScope } from "../../client/sandbox/scope/useSandboxScope";
import { useTier } from "../../client/sandbox/useTier";
import { queryClient } from "../../lib/queryPersistence";
import { operationKey, useOperation } from "../../workbench/operations/operations";
import { useCapabilities } from "../capabilities/useCapabilities";
import { inboundLinksChanged, useInboundLinks } from "../sandbox/useInboundLinks";
import { type OlderSandbox, olderSandboxes } from "./olderSandboxes";

// The older sandboxes the Messages page lists beside the contacts (olderSandboxes.ts), read from the two lists they live
// in: the link cards among this sandbox's capabilities and the links minted here. Both are a maintainer's, as the daemon
// answers neither to anyone else, so a reader below that sees none.

export const useOlderSandboxes = () => {
    const { canShip } = useTier();
    const { capabilities } = useCapabilities();
    const { query } = useInboundLinks(canShip);
    const older = computed(() => (canShip.value ? olderSandboxes(capabilities.value, query.data.value ?? []) : []));
    return { older, find: (key: MaybeRefOrGetter<string | undefined>) => computed((): OlderSandbox | undefined => older.value.find((each) => each.key === toValue(key))) };
};

/** What the Messages page writes about an older sandbox: a link's terms and its waiting tasks, its revoke, a card's removal. */
export interface OlderLinksApi {
    readonly terms: (link: string, input: InboundLinkTermsUpdate) => Promise<void>;
    readonly decide: (link: string, request: string, approve: boolean) => Promise<void>;
    readonly revoke: (link: string) => Promise<void>;
    readonly removeCard: (card: string) => Promise<void>;
}

// Aimed at the sandbox the page stands in, as every write of a component is (client/sandbox/scope/useSandboxScope.ts).
const scopedOlderLinksApi = (scope: SandboxScope): OlderLinksApi => ({
    terms: async (id, input) => {
        await sandboxRaw(`POST /system/links/{id}`, { params: { id }, input });
    },
    decide: async (id, request, approve) => {
        await sandboxRaw(`POST /system/links/{id}/requests/{request}`, { params: { id, request }, input: { approve } });
    },
    revoke: async (id) => {
        await sandboxRaw(`DELETE /system/links/{id}`, { params: { id } });
    },
    removeCard: async (id) => {
        await scope.rpc.capabilities.remove({ id });
        await queryClient.invalidateQueries({ queryKey: scope.key(`capabilities.list`) });
    },
});

export const OLDER_LINKS_API: InjectionKey<OlderLinksApi> = Symbol.for(`intentic.older-links-api`);
const useOlderLinksApi = (): OlderLinksApi =>
    hasInjectionContext() ? (inject(OLDER_LINKS_API, undefined) ?? scopedOlderLinksApi(useSandboxScope())) : scopedOlderLinksApi(activeSandboxScope);

/** The one run at a time on an older sandbox, kept in the operations ledger so it outlives the pane that started it. */
export const olderWork = operationKey<void, NoticeModel>()((key: string) => `messages/older/${key}`);

/** A card pasted in from Add contact, one at a time: its answer is the new card's key on the Messages page. */
export const olderPaste = operationKey<string>()(() => `messages/older/paste`);

/**
 * What a person changes on an older sandbox: a link's terms, a waiting task let through or declined, the link revoked or
 * the card removed (`end`, the run the Messages page leaves the pane on once it is done). Each answer reads the lists again;
 * a refused one is the pane's notice, and the lists keep what the daemon holds.
 */
export const useOlderWrite = (older: () => OlderSandbox) => {
    const api = useOlderLinksApi();
    const work = useOperation(() => olderWork(older().key));
    const write = (tag: string, what: string, failed: string, send: () => Promise<void>) =>
        work.run({
            what,
            tag,
            failed,
            task: async () => {
                try {
                    await send();
                } finally {
                    await inboundLinksChanged();
                }
            },
        });
    return {
        busy: work.busy,
        notice: work.failure,
        terms: (link: string, input: InboundLinkTermsUpdate) => write(`terms`, t(`ui.action.save`), t(`sandbox.linkedSandboxes.couldntSave`), () => api.terms(link, input)),
        decide: (link: string, request: string, approve: boolean) =>
            write(
                `decide`,
                approve ? t(`sandbox.linkedSandboxes.allow`) : t(`sandbox.linkedSandboxes.decline`),
                t(`sandbox.linkedSandboxes.couldntAnswer`),
                () => api.decide(link, request, approve),
            ),
        end: () => {
            const ending = older();
            return ending.kind === `link`
                ? write(`end`, t(`ui.action.revoke`), t(`common.useMintedTokens.couldntRevoke`), () => api.revoke(ending.id))
                : write(`end`, t(`ui.action.remove`), t(`sandbox.messages.older.couldntRemove`), () => api.removeCard(ending.id));
        },
    };
};
