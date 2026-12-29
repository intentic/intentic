<!-- The shelves of the Automations page: everything, then one row per group, so a long list is navigated by what the jobs are for. -->
<script lang="ts">
import type { ViewBadge } from "@intentic/extension-api";
import type { ShelfKind } from "./grouping";

// What the rail draws for a shelf; `conversation` is what conversations armed on themselves (standing/), `blocked` whom
// no agent is started on by itself (blocked/).
export interface RailShelf {
    readonly key: string;
    readonly label: string;
    readonly kind: ShelfKind | `conversation` | `blocked`;
    /** Its part of the tile's number (attention.ts): the one number a shelf wears. */
    readonly badge?: ViewBadge | undefined;
    /** Something on it failed its last run: a point, since the tile leaves it out. */
    readonly failing?: boolean;
}
</script>

<script setup lang="ts">
import { type IconName, type NavGroup, NavRail, Picker, type PickerOptions, Row, SkeletonRows, toneDot, useDevice, useRailMemory } from "@intentic/extension-ui";
import { computed } from "vue";
import { t } from "../i18n.js";
import BadgeChip from "./BadgeChip.vue";

const { shelves, elsewhere, reading = false } = defineProps<{
    shelves: readonly RailShelf[];
    /** The tile's number for the shelves the page does not stand on, said beside the folded rail, whose rows are out of sight. */
    elsewhere?: ViewBadge | undefined;
    /** The automations are still being read: the shelves are placeholders. */
    reading?: boolean;
}>();

const selected = defineModel<string>({ required: true });

// What a shelf is filed by, as its glyph: a group somebody named, the code chores, a role, the remainder, or the
// conversations that armed something on themselves.
const SHELF_ICON = {
    group: `folder`,
    chores: `maintenance`,
    role: `user`,
    other: `boxes`,
    conversation: `comments`,
    blocked: `ban`,
} as const satisfies Record<RailShelf[`kind`], IconName>;

// Last shelf worked, kept across visits, checked against the shelves there are now so an emptied one won't reopen blank.
const picked = useRailMemory(`automations.shelf`, selected, () => shelves.map((shelf) => shelf.key));

// One unlabelled group: a heading would name a distinction the rail doesn't make.
// None while the list is read, so the rail's `#empty` draws the shelves' placeholders instead.
const groups = computed<NavGroup<RailShelf>[]>(() => (reading ? [] : [{ key: `shelves`, items: [...shelves] }]));

const { mobile } = useDevice();

// The rail's same model as a picker, what its row marks said in words.
const options = computed<PickerOptions<string>>(() => [
    { options: [{ value: ``, label: t(`automationRail.all`), icon: `automations` }] },
    {
        label: t(`automationRail.groups`),
        options: shelves.map((shelf) => ({
            value: shelf.key,
            label: shelf.label,
            description: shelf.badge?.tooltip ?? (shelf.failing === true ? t(`automationRail.failing`) : undefined),
            icon: SHELF_ICON[shelf.kind],
        })),
    },
]);
</script>

<template>
    <div v-if="mobile" class="flex items-center gap-2">
        <Picker v-model="picked" :options="options" :aria-label="t(`automationRail.group`)" :header="t(`automationRail.show`)" class="min-w-0 flex-1 text-xs" />
        <BadgeChip v-if="elsewhere" :badge="elsewhere" />
    </div>

    <NavRail v-else :aria-label="t(`automationRail.groups`)" :groups="groups">
        <!-- Ungrouped so it can't be pushed out of reach: this is the state the rail always returns to. -->
        <template #pinned>
            <Row as="button" density="dense" icon="automations" :title="t(`automationRail.all`)" :selected="picked === ``" class="rounded-md" @click="picked = ``" />
        </template>

        <!-- Gap, not divider: the shelves' own `flex flex-col gap-0.5`, at the rail's dense tier. -->
        <template v-if="reading" #empty>
            <div class="flex flex-col gap-0.5"><SkeletonRows :rows="3" density="dense" /></div>
        </template>

        <template #row="{ item: shelf }">
            <Row
                :key="shelf.key"
                as="button"
                density="dense"
                :icon="SHELF_ICON[shelf.kind]"
                :title="shelf.label"
                :selected="picked === shelf.key"
                class="rounded-md"
                @click="picked = shelf.key"
            >
                <template v-if="shelf.badge || shelf.failing" #meta>
                    <BadgeChip v-if="shelf.badge" :badge="shelf.badge" />
                    <span v-else :class="toneDot(`danger`, `block size-1.5 rounded-full`)" role="img" :aria-label="t(`automationRail.failing`)" />
                </template>
            </Row>
        </template>
    </NavRail>
</template>
