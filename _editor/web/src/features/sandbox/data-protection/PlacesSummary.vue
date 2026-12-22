<script setup lang="ts">
import type { DataFlow } from "@intentic/sandbox-contract/schemas/compliance";
import { endpointProvider } from "@intentic/sandbox-contract/models/agent-catalog";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { BrandMark, Row, RowGroup } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import ProviderLogo from "../../../parts/providers/ProviderLogo.vue";
import { GROUP_ICON, groupPlaces } from "./dataProtection";
import type { usePlaceFaces } from "./usePlaceFaces";

// Where data goes under Comfort, at a glance: a row per kind of place, what it receives, and who that is, each with its
// mark and country. Nothing here is left to do, so nothing is counted or warned of; what an officer reads about each
// place (personal data, the shield, the EEA) is the page's Advanced side (PlacesView.vue).

const { flows, faceOf } = defineProps<{ flows: readonly DataFlow[]; faceOf: ReturnType<typeof usePlaceFaces>[`faceOf`] }>();

const t = useT();

// The model provider behind a flow, whose logo the model picker draws too: a subscription by its own id, an address or a
// model on this server as the endpoint it is.
const providerOf = (flow: DataFlow): AgentProvider | undefined => {
    if (flow.group !== `models`) {
        return undefined;
    }
    const id = flow.id.slice(flow.kind.length + 1);
    return flow.kind === `model-provider` ? id : endpointProvider(id);
};

const groups = computed(() =>
    groupPlaces(flows).map(({ group, places }) => ({
        group,
        places: places.map((place) => {
            const face = faceOf(place.flow);
            return { ...place, provider: providerOf(place.flow), brand: face?.logo === undefined && face?.icon === undefined ? undefined : face };
        }),
    })),
);
</script>

<template>
    <RowGroup :label="t(`sandbox.dataProtection.inUse`)">
        <Row
            v-for="entry in groups"
            :key="entry.group"
            :icon="GROUP_ICON[entry.group]"
            :title="t(`sandbox.dataProtection.group.${entry.group}`)"
            :description="t(`sandbox.dataProtection.receives.${entry.group}`)"
            indent
        >
            <template #below>
                <ul class="flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
                    <li v-for="{ flow, name, where, provider, brand } in entry.places" :key="flow.id" class="flex min-w-0 items-center gap-1.5">
                        <ProviderLogo v-if="provider !== undefined" :provider class="shrink-0 text-muted" />
                        <!-- A plain mark draws at five eighths of its box: at 18 it is the model logos' size, and the margin takes back the rest. -->
                        <BrandMark v-else-if="brand !== undefined" plain :size="18" :name :logo="brand.logo" :icon="brand.icon" class="-mx-0.75 shrink-0 text-muted" />
                        <span class="min-w-0 truncate text-content">{{ name }}</span>
                        <span v-if="where !== undefined" class="shrink-0 text-subtle">{{ where }}</span>
                    </li>
                </ul>
            </template>
        </Row>
    </RowGroup>
</template>
