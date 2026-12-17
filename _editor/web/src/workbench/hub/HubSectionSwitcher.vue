<!-- A narrow pane's way between a hub's sections: the open one named on one control, the rail's whole index a press away. -->
<script setup lang="ts">
import { type NavGroup, NavRail, ResponsiveOverlay } from "@intentic/ui";
import { countBadgePlate } from "@intentic/ui/count-badge";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import type { RouteLocationRaw } from "vue-router";
import { badgeSpeaks, RUNNING_MARK_CLASS } from "../views/viewBadge";
import { type HubTab, hubNewsElsewhere } from "./hubNav";
import HubRailRow from "./HubRailRow.vue";
import HubRowBadge from "./HubRowBadge.vue";

// THE RAIL, FOLDED TO ITS PICKED ROW (2026-12-08). A pane too narrow for the rail beside the page drew every section as a
// pill above it, wrapped into three or four lines (fourteen on a sandbox, more with extensions): the whole index stood
// between the reader and the page they had already picked, and a first-time reader met a wall of words before any
// setting. Now the pane shows where you are, as the rail's own raised row with a chevron, and the rail itself, groups,
// counts and all, opens from it. The search beside it still finds any page or setting by name.

const t = useT();

// Two roots, the control and its overlay: a caller's class sizes the control, which is what stands in its row.
defineOptions({ inheritAttrs: false });

const { groups, active, linkTo } = defineProps<{
    /** The rail's groups, as drawn there. */
    groups: readonly NavGroup<HubTab>[];
    /** The row the open section is drawn under. */
    active: HubTab | undefined;
    /** Where a row goes; the hub owns its addresses. */
    linkTo: (row: HubTab) => RouteLocationRaw;
}>();

// The open row as the index draws it, so the control wears the glyph its row does there (a hub of view sections
// canonicalizes them, HubLayout's `sectionIcons`).
const current = computed(() => groups.flatMap((group) => group.items).find((row) => row.slug === active?.slug) ?? active);

const trigger = ref<HTMLButtonElement | undefined>(undefined);
const open = ref(false);

// The rows folded away still speak, as one mark: the most pressing of their chips, or a run behind one of them.
const elsewhere = computed(() =>
    hubNewsElsewhere(
        groups.flatMap((group) => group.items),
        active?.slug,
    ),
);
const elsewhereTone = computed(() => (elsewhere.value !== undefined && `tone` in elsewhere.value ? elsewhere.value.tone : undefined));
const elsewhereRunning = computed(() => (elsewhere.value !== undefined && `running` in elsewhere.value ? elsewhere.value.running : undefined));
</script>

<template>
    <!-- The rail's picked row, inked the same way (`ui-row-select-on`), so the narrow pane and the wide one name the open
         section alike; the chevron says the rest of the index is under it. Its own chip rides beside its name, as on the
         rail; the news of the rows folded away is a mark on the control's corner, the app's sign for "something inside"
         (AccountPanel's), since beside the name it read as the open section's own. -->
    <button
        ref="trigger"
        v-bind="$attrs"
        type="button"
        class="ui-row-select ui-row-select-on relative flex h-8 min-w-0 items-center gap-2 rounded-lg pl-2.5 pr-2 text-left max-md:h-10"
        aria-haspopup="dialog"
        :aria-expanded="open"
        v-tooltip.bottom="open ? undefined : (elsewhereRunning ?? (elsewhereTone === undefined ? undefined : t(`shell.hubLayout.elsewhere`)))"
        @click="open = !open"
    >
        <Icon v-if="current !== undefined" :name="current.icon" class="shrink-0 text-sm" data-select-glyph aria-hidden="true" />
        <span class="min-w-0 truncate text-sm font-semibold text-content" data-select-title>{{ current?.label ?? t(`shell.hubLayout.sections`) }}</span>
        <HubRowBadge v-if="current?.badge !== undefined && badgeSpeaks(current.badge)" :badge="current.badge" />
        <Icon name="chevron-down" class="ml-1 shrink-0 text-2xs text-subtle" aria-hidden="true" />
        <span
            v-if="elsewhereTone !== undefined"
            class="pointer-events-none absolute -right-0.5 -top-0.5 size-2.5 rounded-full ring-2 ring-canvas"
            :class="countBadgePlate(elsewhereTone)"
            aria-hidden="true"
        />
        <span
            v-else-if="elsewhereRunning !== undefined"
            class="pointer-events-none absolute -right-1 -top-1 flex rounded-full bg-canvas text-2xs"
            :class="RUNNING_MARK_CLASS"
            aria-hidden="true"
        >
            <Icon name="spinner" spin />
        </span>
        <span v-if="elsewhere !== undefined" class="sr-only">{{ elsewhereRunning ?? t(`shell.hubLayout.elsewhere`) }}</span>
    </button>

    <!-- The rail's own index at the rail's own width, so a section is found where the wide pane keeps it. -->
    <ResponsiveOverlay v-model="open" :anchor="trigger" :header="t(`shell.hubLayout.sections`)" side="bottom" panel-class="w-68 max-h-[min(36rem,70vh)] p-2">
        <NavRail :aria-label="t(`shell.hubLayout.sections`)" :groups="groups">
            <template #row="{ item: tab }">
                <HubRailRow :key="tab.slug" :tab="tab" :to="linkTo(tab)" :selected="tab.slug === active?.slug" @click="open = false" />
            </template>
        </NavRail>
    </ResponsiveOverlay>
</template>
