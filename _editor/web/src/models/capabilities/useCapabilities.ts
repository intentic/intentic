import { t } from "@intentic/ui/i18n";
import type { AddCapabilityInput } from "@intentic/capability-catalog";
import type { RemoteRefs } from "@intentic/sandbox-contract/schemas/git/remote-refs";
import type { CapabilityKind, CapabilityProbe, CapabilityRecommendation, CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import type { Marketplace } from "@intentic/sandbox-contract/schemas/marketplace";
import { useMutation, useQueryClient } from "@tanstack/vue-query";
import type { Loaded } from "@intentic/extension-api";
import { computed } from "vue";
import { untilResult } from "../../lib/intenticStream";
import { SandboxHttpError } from "../../client/sandbox/sandboxHttpError";
import { type ProcedureInput, sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { ENVIRONMENT, rpcKey } from "../../lib/queryKeys";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { useTier } from "../../client/sandbox/useTier";
import { isExtensionKind } from "./connections";

// The sandbox's unified capability manifest (.intentic/config/capabilities.json), read/written via the daemon's
// /capabilities routes. `add` streams its apply, like the provision flow.

// A catalog form's answer as the daemon takes it: the form fills config by field, as strings, and the daemon's schema
// coerces and validates it, refusing what does not fit in its own words; checking it here would pre-empt those.
const asDeclared = (input: AddCapabilityInput): ProcedureInput<`capabilities.add`> => input as ProcedureInput<`capabilities.add`>;

// Named for the background loader (composables/prefetch), which warms the "+" view's list into this same entry.
export const capabilitiesKey = rpcKey(`capabilities.list`);

// Whole payload, not just `.capabilities`: the daemon also derives which capabilities the workspace asks for, which
// badges the catalog grid.
export const fetchCapabilities = (): Promise<{ capabilities: CapabilitySummary[]; recommendations: CapabilityRecommendation[] }> =>
    sandboxRpc.capabilities.list();

// Resolves a Claude Code plugin marketplace repo into installable entries: the daemon clones it, reads
// .claude-plugin/marketplace.json, and maps each entry onto plugin-capability config. POST so a private
// marketplace's token never rides a URL.
export const browseMarketplace = (url: string, token?: string): Promise<Marketplace> =>
    sandboxRpc.capabilities.marketplace({ url, ...(token !== undefined && token !== `` ? { token } : {}) });

// What a repository offers, so a form can pin a commit without anyone reading a sha off a web page: the daemon asks
// the remote with `git ls-remote`, cloning nothing. POST for the same reason as the marketplace read, the token.
// Without a token, the daemon reads it with a GitHub or GitLab card's, `gitConnection` the one the form chose.
export const readRemoteRefs = (url: string, token?: string, keeping?: string, gitConnection?: string): Promise<RemoteRefs> => {
    const ask: ProcedureInput<`capabilities.refs`> = {
        url,
        ...(token === undefined || token === `` ? {} : { token }),
        // Names the connection whose stored token a VAULTED marker stands for; nothing to resolve on an add.
        ...(keeping === undefined || keeping === `` ? {} : { keeping }),
    };
    if (gitConnection !== undefined && gitConnection !== ``) {
        ask.gitConnection = gitConnection;
    }
    return sandboxRpc.capabilities.refs(ask);
};

// Dials the service the way the connection would and returns what it said (daemon's capabilities/probe.ts). Nothing
// is written, so this is a plain call, not a mutation: there's no cache to invalidate.
export const probeCapability = (input: AddCapabilityInput): Promise<CapabilityProbe> => sandboxRpc.capabilities.probe(asDeclared(input));

// Replaces just a capability's secret. Mutation only, no bundled useQuery, so a SecretField mount never refires
// /capabilities; only the capability list and secret inventory refresh.
export function useCapabilitySecret() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: ({ id, value }: { id: string; value: string }) => sandboxRpc.capabilities.setSecret({ id, value }),
        onSuccess: async () => {
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: capabilitiesKey }),
                queryClient.invalidateQueries({ queryKey: rpcKey(`secrets.inventory`) }),
            ]);
        },
    });
}

// Polls only while a pending capability is settling: something under way outside the browser (a phone linking, a
// download) that moves on its own. A pending one waiting on a person, or on a device coming back, is left to the pushes
// that announce it. Three seconds because the thing shown is often a code the reader is copying, and a stale one looks
// live.
const PENDING_POLL_MS = 3_000;

// What a member below maintainer reads here: the sandbox floors this list at maintainer, so for them its answer is known
// without asking, and it is "none". A refused read left waiting, or failed, kept the rail and extension pages from ever
// settling for those members (sectionTiles.ts, ExtensionHost.vue).
const NONE_READABLE: Loaded<Awaited<ReturnType<typeof fetchCapabilities>>> = {
    state: `ready`,
    data: { capabilities: [], recommendations: [] },
    refreshing: false,
    refreshError: undefined,
};

export function useCapabilities() {
    const queryClient = useQueryClient();
    const { canShip } = useTier();

    const { query, error, loaded: read } = useSandboxQuery({
        queryKey: capabilitiesKey,
        queryFn: fetchCapabilities,
        enabled: canShip,
        // allow(product-polling): a settling connection is probed when it is read (status-cache), and the `capabilities` push follows that probe; only while one settles
        refetchInterval: ({ state }) =>
            (state.data?.capabilities ?? []).some((capability) => capability.status.state === `pending` && capability.status.settling === true)
                ? PENDING_POLL_MS
                : false,
    });
    // Adding/removing a capability can recompose the environment overlay, so refresh the Environment tile too; a
    // platform capability also scaffolds rail panels, so refresh those as well. An extension is a capability too, and
    // the extension list is those capabilities resolved to manifests: without its refresh an install from Browse left
    // the card offering Install and the Installed list a row short until a page reload.
    // Only the list the write shows up in is waited for (2026-12-23): the button stayed busy for as long as the slowest of
    // the four took to be read again, and the environment's is a build plan.
    const refresh = async (kind: CapabilityKind | undefined): Promise<void> => {
        const extensions = queryClient.invalidateQueries({ queryKey: rpcKey(`extensions.list`) });
        void queryClient.invalidateQueries({ queryKey: ENVIRONMENT.of() });
        void queryClient.invalidateQueries({ queryKey: rpcKey(`panels.list`) });
        await Promise.all([
            queryClient.invalidateQueries({ queryKey: capabilitiesKey }),
            ...(kind !== undefined && isExtensionKind(kind) ? [extensions] : []),
        ]);
    };
    const kindOf = (id: string): CapabilityKind | undefined => query.data.value?.capabilities.find((capability) => capability.id === id)?.kind;

    // Reads the streamed apply, calling onLine per frame and throwing on an error frame or an end with no result; refreshes
    // the lists once it settles, failed or not, since an apply that failed part way may already have changed what they show.
    const add = async (input: AddCapabilityInput, onLine?: (line: Record<string, unknown>) => void): Promise<void> => {
        const lines = await sandboxRpc.capabilities.add(asDeclared(input)).catch((failure: unknown) => {
            throw failure instanceof SandboxHttpError ? new Error(failure.said.message ?? t(`capabilities.useCapabilities.couldNotAddStatus`, { status: failure.status })) : failure;
        });
        try {
            await untilResult(lines, { failed: () => t(`capabilities.useCapabilities.applyFailed`), onLine });
        } finally {
            await refresh(input.kind);
        }
    };

    const remove = useMutation({
        mutationFn: (id: string) => sandboxRpc.capabilities.remove({ id }),
        onSuccess: (_removed, id) => refresh(kindOf(id)),
    });

    // Renames a connection; the daemon carries what the old name keyed and re-derives the rest, so the same lists
    // are read again (a rename rewrites skills/env the same way an add does, and moves an extension's panels).
    const rename = useMutation({
        mutationFn: ({ id, to }: { id: string; to: string }) => sandboxRpc.capabilities.rename({ id, to }),
        onSuccess: (_renamed, { id }) => refresh(kindOf(id)),
    });

    // "Not needed": stops suggesting this tile until the workspace evidence changes; only the capability list
    // refreshes.
    const dismissRecommendation = useMutation({
        mutationFn: (entry: string) => sandboxRpc.capabilities.dismiss({ entry }),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: capabilitiesKey }),
    });

    const loaded = computed(() => (canShip.value ? read.value : NONE_READABLE));
    const capabilities = computed<CapabilitySummary[]>(() => query.data.value?.capabilities ?? []);
    const recommendations = computed<CapabilityRecommendation[]>(() => query.data.value?.recommendations ?? []);
    return {
        capabilities,
        // What the workspace asks for but isn't activated, by catalog tile rather than kind (several connectors share
        // `cli`); the evidence renders verbatim beside the claim.
        recommendationFor: (tile: string): CapabilityRecommendation | undefined =>
            recommendations.value.find((recommendation) => recommendation.entry === tile),
        // Where the manifest stands: the rail's half of "absent vs. not known yet" (see usePanels.loaded).
        loaded,
        error,
        isLoading: query.isLoading,
        refetch: query.refetch,
        add,
        remove,
        rename,
        dismissRecommendation,
    };
}
