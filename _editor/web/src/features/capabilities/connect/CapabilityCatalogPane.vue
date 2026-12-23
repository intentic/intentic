<!-- What there is to connect, and what is connected: the filter over the rail's slice, drawn as tiles, or on the Connected
     slice as the connections themselves. -->
<script setup lang="ts">
import type { CapabilityCatalogEntry } from "@intentic/capability-catalog";
import { Button, FilterBar, Section, toneTint, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import CatalogGrid from "../../../components/catalog/CatalogGrid.vue";
import CatalogSkeleton from "../../../components/catalog/CatalogSkeleton.vue";
import CatalogTile from "../../../components/catalog/CatalogTile.vue";
import { entryDescription, entryName } from "../../../models/capabilities/catalogCopy";
import type { ConnectRun } from "../../../models/capabilities/connect/connectRun";
import { entryIcon } from "../../../models/capabilities/tiles";
import type { useCapabilityCatalog } from "../capabilityCatalog";
import CapabilityConnections from "./connected/CapabilityConnections.vue";
import CapabilityEffects from "./CapabilityEffects.vue";

const t = useT();

const { catalog, making, icons, walkCount, opening, outlined } = defineProps<{
    catalog: ReturnType<typeof useCapabilityCatalog>;
    /** The connections being made now, by the tile each is on. */
    making: ReadonlyMap<string, ConnectRun>;
    icons: ReadonlyMap<string, string>;
    /** How many connections the workspace's own code asks for. */
    walkCount: number;
    /** Not read yet: nothing is listed, and nothing is said to be missing. */
    opening: boolean;
    /** Its outline is drawn meanwhile, once the wait is long enough to see. */
    outlined: boolean;
}>();
const search = defineModel<string>({ required: true });
const emit = defineEmits<{ pick: [entry: CapabilityCatalogEntry]; open: [entry: string, connection: string]; setup: [] }>();

const { activeScope, inCategory, groupedCatalog, connectionGroups, showingConnections, nothingMatches, badgeEffects } = catalog;
</script>

<template>
    <div class="flex min-h-0 flex-1 flex-col gap-3">
        <!-- Offered as one action rather than badges to hunt for, above the filter since it's not one. -->
        <div v-if="walkCount > 0" :class="toneTint(`info`, `soft`, `flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3`)">
            <Icon name="sparkles" class="text-info" />
            <div class="min-w-0 flex-1">
                <div class="text-sm text-content">
                    {{ t(`capabilities.capabilities.workspaceAsksFor`, { count: walkCount }, walkCount) }}
                </div>
                <div class="text-xs text-muted">
                    {{ t(`capabilities.capabilities.eachOneSomethingOwn`) }}
                </div>
            </div>
            <Button tier="accent" :label="t(`capabilities.capabilities.setUp`)" size="small" @click="emit(`setup`)">
                <template #icon><Icon name="arrow-right" /></template>
            </Button>
        </div>

        <!-- Bar sits on the grid it narrows, spanning it; picking the slice is the rail's job, not repeated here. -->
        <FilterBar
            v-model="search"
            :placeholder="
                showingConnections ? t(`capabilities.capabilities.filterByNameHost`) : t(`capabilities.capabilities.filterByNameWhat`)
            "
        />

        <!-- `pr-2` keeps tiles clear of the scrollbar; the reserved gutter stops the grid shifting when a filter removes the last row. -->
        <div class="scrollbar-stable @container flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto pr-2">
            <!-- Which services there are and which are connected decide the slice itself, so neither is guessed at. -->
            <CatalogSkeleton v-if="outlined" :tiles="12" />
            <!-- The one slice that isn't a shorter catalog: it answers "what have I got" with the connections themselves, named and stated. -->
            <CapabilityConnections v-else-if="!opening && showingConnections" :groups="connectionGroups" :icons="icons" @open="(entry, connection) => emit(`open`, entry, connection)" />

            <!-- Headings only when the grid spans more than one category; a single category's heading is already the page description. -->
            <template v-else-if="!opening">
                <!-- Label alone: the category's own sentence is already the page description once the rail points at it. -->
                <Section v-for="group in groupedCatalog" :key="group.label" :label="inCategory ? undefined : group.label">
                    <CatalogGrid>
                        <CatalogTile
                            v-for="tile in group.entries"
                            :key="tile.entry.id"
                            :name="entryName(tile.entry)"
                            :description="entryDescription(tile.entry)"
                            :logo="tile.entry.logo"
                            :icon="entryIcon(tile.entry)"
                            @click="emit(`pick`, tile.entry)"
                        >
                            <template #marks>
                                <!-- Count shown only above one: a lone tick already means connected. -->
                                <span
                                    v-if="making.has(tile.entry.id)"
                                    v-tooltip.top="t(`capabilities.connectSteps.connecting`)"
                                    class="inline-flex shrink-0 items-center text-2xs text-info"
                                    role="img"
                                    :aria-label="t(`capabilities.connectSteps.connecting`)"
                                >
                                    <Icon name="spinner" spin />
                                </span>
                                <span
                                    v-else-if="tile.connected > 0"
                                    v-tooltip.top="t(`capabilities.capabilities.connected`, { connected: tile.connected })"
                                    class="inline-flex shrink-0 items-center gap-0.5 text-2xs text-success"
                                    :aria-label="t(`capabilities.capabilities.connected`, { connected: tile.connected })"
                                >
                                    <Icon name="check-circle" />
                                    <template v-if="tile.connected > 1">{{ tile.connected }}</template>
                                </span>
                                <!-- The scan's finding rides its own badge; the tooltip carries the claim and the evidence so it stays checkable. -->
                                <span
                                    v-if="tile.recommendation"
                                    v-tooltip.top="{
                                        title: t(`capabilities.capabilities.recommendedTitle`),
                                        tone: `info`,
                                        rows: [{ label: t(`capabilities.capabilities.evidence`), value: tile.recommendation.evidence }],
                                        note: tile.recommendation.reason,
                                    }"
                                    class="shrink-0 text-2xs text-info"
                                    :aria-label="t(`capabilities.capabilities.recommended2`, { reason: tile.recommendation.reason })"
                                >
                                    <Icon name="sparkles" />
                                </span>
                                <CapabilityEffects :effects="badgeEffects(tile.entry)" :compact="true" />
                            </template>
                        </CatalogTile>
                    </CatalogGrid>
                </Section>
            </template>

            <!-- Reachable only via the filter, since every slice the rail offers has something in it; answers about whichever list is actually on screen. -->
            <div v-if="nothingMatches && !opening" :class="ui.emptyState()">
                <p class="text-sm">
                    {{ t(`capabilities.capabilities.nothingInMatches`, { label: activeScope.label, trim: search.trim() }) }}
                </p>
                <p v-if="showingConnections" class="mt-1 text-xs text-muted">
                    {{ t(`capabilities.capabilities.connectionsSearchedByName`) }}
                </p>
                <p v-else class="mt-1 text-xs text-muted">
                    {{ t(`capabilities.capabilities.capabilitiesSearchedByName`) }}
                </p>
            </div>
        </div>
    </div>
</template>
