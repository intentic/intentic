<!-- The Connections page's rail: what is here (Connected, the Devices board, Recommended), then the catalog of what can be
     added, All and its categories, bounded by category count rather than by how many tiles exist. -->
<script lang="ts">
import type { IconName, Tip } from "@intentic/ui";

export interface CapabilityScope {
    /** `` is the spelling of "no filter": the URL simply omits the parameter. */
    readonly key: string;
    readonly label: string;
    readonly icon: IconName;
    /** Tiles in this slice; undefined while what it counts is still being read, which is not none. */
    readonly total: number | undefined;
    /** How many of them already have a connection. */
    readonly connected: number;
    /** For a slice whose total isn't a tile count (Connected counts connections): how many tiles those span. */
    readonly tiles?: number;
    /** For a slice that counts something else altogether (the Devices board counts computers): what, for its tooltip. */
    readonly counts?: string;
}
</script>

<script setup lang="ts">
import { type NavGroup, NavRail, Picker, type PickerOptions, Row, useCompact, useRailMemory } from "@intentic/ui";
import { computed } from "vue";
import { useT } from "@intentic/ui/i18n";

const t = useT();

const {
    pinned,
    all,
    categories,
    remembered = () => true,
    active,
} = defineProps<{
    /** What is here, across every category: connected, the Devices board, recommended. */
    pinned: readonly CapabilityScope[];
    /** The catalog's head: every tile there is to add. */
    all: CapabilityScope;
    categories: readonly CapabilityScope[];
    /** Whether a slice is one a later visit reopens; a slice at an address of its own is not. */
    remembered?: (key: string) => boolean;
    /** The slice on screen, which an address naming none resolves to. */
    active: string;
}>();

// The slice the address names, `` for none: what a later visit's empty address reopens from this browser's memory.
const selected = defineModel<string>({ required: true });

// Last-browsed slice persists across visits, pinned rows included.
const picked = useRailMemory(`capabilities.category`, selected, () =>
    [...pinned, all, ...categories].map((scope) => scope.key).filter((key) => remembered(key)),
);

// Two groups, as the page has two halves: what is here (unlabelled, pinned above), and what can be added, under its
// heading.
const groups = computed<NavGroup<CapabilityScope>[]>(() => [{ key: `add`, label: t(`capabilities.capabilityRail.add`), items: [all, ...categories] }]);

const tone = (scope: CapabilityScope): string => (scope.connected > 0 ? `text-success` : ``);
const meta = (scope: CapabilityScope): Tip => {
    if (scope.counts !== undefined) {
        return { title: scope.label, rows: [{ label: scope.counts, value: scope.total ?? `` }] };
    }
    return scope.tiles === undefined
        ? {
              title: scope.label,
              rows: [
                  { label: t(`capabilities.capabilityRail.capabilities`), value: scope.total ?? `` },
                  { label: t(`capabilities.capabilityRail.connected`), value: scope.connected === 0 ? `` : scope.connected },
              ],
          }
        : {
              title: scope.label,
              rows: [
                  { label: t(`capabilities.capabilityRail.connections`), value: scope.total ?? `` },
                  { label: t(`capabilities.capabilityRail.capabilities`), value: scope.tiles },
              ],
          };
};

// Asked of the split above, not of the screen: the grid beside this rail is only as wide as the workspace pane.
const compact = useCompact();

// Same model as options; `description` carries the count shown in the Picker's right column.
const options = computed<PickerOptions<string>>(() => [
    ...(pinned.length === 0
        ? []
        : [{ options: pinned.map((scope) => ({ value: scope.key, label: scope.label, description: String(scope.total ?? ``), icon: scope.icon })) }]),
    {
        label: t(`capabilities.capabilityRail.add`),
        options: [all, ...categories].map((scope) => ({
            value: scope.key,
            label: scope.label,
            description: String(scope.total ?? ``),
            icon: scope.icon,
        })),
    },
]);
</script>

<template>
    <Picker
        v-if="compact"
        :model-value="active"
        :options="options"
        @update:model-value="(key?: string) => (picked = key ?? ``)"
        :aria-label="t(`capabilities.capabilityRail.capabilityCategory`)"
        :header="t(`shared.category`)"
        class="w-full text-xs"
    />

    <NavRail v-else :aria-label="t(`capabilities.capabilityRail.capabilityCategories`)" :groups="groups">
        <!-- Not members of any group: what is here, above what can be added. -->
        <template #pinned>
            <Row
                v-for="scope in pinned"
                :key="scope.key"
                as="button"
                density="dense"
                :icon="scope.icon"
                :title="scope.label"
                :selected="active === scope.key"
                class="rounded-md"
                @click="picked = scope.key"
            >
                <template #meta>
                    <span v-if="scope.total === undefined" class="skeleton block h-2.5 w-3" aria-hidden="true" />
                    <span v-else v-tooltip.bottom="meta(scope)" :class="tone(scope)">{{ scope.total }}</span>
                </template>
            </Row>
        </template>

        <template #row="{ item: scope }">
            <Row
                :key="scope.key"
                as="button"
                density="dense"
                :icon="scope.icon"
                :title="scope.label"
                :selected="active === scope.key"
                class="rounded-md"
                @click="picked = scope.key"
            >
                <template #meta>
                    <span v-tooltip.bottom="meta(scope)" :class="tone(scope)">{{ scope.total }}</span>
                </template>
            </Row>
        </template>
    </NavRail>
</template>
