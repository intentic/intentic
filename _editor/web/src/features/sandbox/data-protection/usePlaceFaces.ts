import type { DataFlow } from "@intentic/sandbox-contract/schemas/compliance";
import { computed } from "vue";
import { capabilityTile, type CapabilityFace } from "../../../models/capabilities/tiles";
import { useCapabilities } from "../../../models/capabilities/useCapabilities";
import { useExtensions } from "../../../models/extensions/useExtensions";

// The daemon names a connection by its card's id (`posthog`); the editor knows the card as a person does ("PostHog", with
// its logo). A flow's id carries the connection's (`connector:posthog`), so the two join here.
export const usePlaceFaces = () => {
    const { capabilities } = useCapabilities();
    const { enabled } = useExtensions();
    const faces = computed(() => new Map(capabilities.value.map((capability) => [capability.id, capabilityTile(capability, enabled.value)] as const)));
    const faceOf = (flow: DataFlow): CapabilityFace | undefined => faces.value.get(flow.id.slice(flow.kind.length + 1));
    return {
        faceOf,
        /** The flow under its card's own name, unless the connection was given one (a mailbox called `invoices`). */
        named: (flow: DataFlow): DataFlow => {
            const face = faceOf(flow);
            return face !== undefined && face.id === flow.name ? { ...flow, name: face.name } : flow;
        },
    };
};
