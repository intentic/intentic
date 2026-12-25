import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { REACHABLE_CREDENTIAL_KINDS } from "@intentic/sandbox-contract/schemas/members";
import { computed } from "vue";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { capabilityTile } from "../../../models/capabilities/tiles";
import { capabilitiesKey, fetchCapabilities } from "../../../models/capabilities/useCapabilities";
import { useExtensions } from "../../../models/extensions/useExtensions";

// THE CONNECTIONS A REACH CAN HOLD BACK, each with the service it is and its mark: what the picker lists (ReachPicker)
// and what a role's Access tab draws. Only the kinds with a credential to withhold; the rest (Docker, a VPN, a local
// model) are named apart, since nothing withholds them. Read off the entry the Capabilities page fills.

export interface Connection {
    readonly id: string;
    /** The service it is, by its tile's name; undefined where no tile is installed for it. */
    readonly family: string | undefined;
    /** The same, only where the connection's own name does not already say so. */
    readonly service: string | undefined;
    readonly logo: string | undefined;
    readonly icon: string | undefined;
}

const withholdable = (capability: CapabilitySummary): boolean => REACHABLE_CREDENTIAL_KINDS.includes(capability.kind);

export function useConnections() {
    const { query } = useSandboxQuery({ queryKey: capabilitiesKey, queryFn: fetchCapabilities });
    const { enabled: extensions } = useExtensions();
    const capabilities = computed<CapabilitySummary[]>(() => query.data.value?.capabilities ?? []);

    const connections = computed(() =>
        capabilities.value.filter(withholdable).map((capability): Connection => {
            // A connection whose tile is not installed here is named by itself alone, never by its kind's internal word.
            const tile = capabilityTile(capability, extensions.value);
            return {
                id: capability.id,
                family: tile?.name,
                service: tile === undefined || tile.name.toLowerCase() === capability.id.toLowerCase() ? undefined : tile.name,
                logo: tile?.logo,
                icon: tile?.icon,
            };
        }),
    );
    // The kinds nothing withholds, by the name a person knows them by.
    const alwaysShared = computed(() =>
        capabilities.value
            .filter((capability) => !withholdable(capability))
            .map((capability) => capabilityTile(capability, extensions.value)?.name ?? capability.id),
    );
    return { connections, alwaysShared, pending: query.isPending };
}
