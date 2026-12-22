import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { computed, type ComputedRef, type Ref } from "vue";
import { useSandboxScope } from "../../client/sandbox/scope/useSandboxScope";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { keepWithinSandbox } from "../../lib/queryKeys";

// A site changes its icon about never, and the daemon holds what it found; an hour lets one that did not answer be asked
// again without a reload.
const FRESH_MS = 60 * 60_000;

// The settings that decide which site a connection is on; anything else moving asks nothing again.
const siteFacts = ({ id, kind, config }: CapabilitySummary): string =>
    [id, kind, config[`platform`], config[`homeUrl`], config[`loginUrl`], config[`email`]].join(` `);

/**
 * The icon of the site each browser session and email identity is on, by connection id (the daemon's site-icons.ts). Read
 * while `shown`, once per set of connections. A connection it names no icon for keeps its tile's own mark.
 */
export const useCapabilityIcons = (
    capabilities: Readonly<Ref<readonly CapabilitySummary[]>>,
    shown: Readonly<Ref<boolean>>,
): ComputedRef<ReadonlyMap<string, string>> => {
    const scope = useSandboxScope();
    const sites = computed(() =>
        capabilities.value
            .filter(({ kind }) => kind === `browser` || kind === `identity`)
            .map(siteFacts)
            .toSorted(),
    );
    const queryKey = computed(() => scope.key(`capabilities.icons`, undefined, sites.value.join(`\n`)));
    const { query } = useSandboxQuery(
        {
            queryKey,
            queryFn: () => scope.rpc.capabilities.icons(),
            // compat(daemon<1.469.0): the capabilities.icons route; without it every tile keeps its glyph.
            enabled: computed(() => shown.value && sites.value.length > 0 && scope.supportsRoute(`capabilities.icons`)),
            staleTime: FRESH_MS,
            placeholderData: keepWithinSandbox(queryKey),
        },
        scope.at,
    );
    return computed(() => new Map((query.data.value?.icons ?? []).flatMap(({ icon, connections }) => connections.map((id) => [id, icon] as const))));
};
