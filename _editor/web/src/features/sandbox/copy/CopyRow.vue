<!-- One thing the copy page offers: its box, its mark and name, the one fact worth knowing about it, its size, and for a
     folder the way in. A line of its own rather than a <Row>, since hundreds stand under one heading: the box, the name
     and the size are all a person reads down such a list. -->
<script setup lang="ts">
import type { CopyItem } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { Checkbox, Icon, ui, vTooltip } from "@intentic/ui";
import { formatBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { Tick } from "../../../models/copies/copyPlan";
import AppMark from "../../run/apps/AppMark.vue";
import { itemIcon, itemNote } from "./copyWords";

const {
    item,
    tick,
    credentials,
    inset = 1,
    open = false,
    opening = false,
    held = false,
} = defineProps<{
    item: CopyItem;
    tick: Tick;
    /** Whether sign-ins and keys go too, which says what this one is without them. */
    credentials: boolean;
    /** How far in from the card's edge it stands, in rem: a folder's parts stand under it. */
    inset?: number;
    /** A folder shown with what is in it. */
    open?: boolean;
    opening?: boolean;
    /** Its box does not answer: it stays behind with the sign-ins, or it cannot be copied. */
    held?: boolean;
}>();
const emit = defineEmits<{ press: []; toggle: [] }>();

const t = useT();
const note = computed(() => itemNote(item, credentials));
const faded = computed(() => (held ? `opacity-60` : ``));
</script>

<template>
    <component
        :is="held ? `div` : `label`"
        class="flex min-h-10 items-center gap-3 py-1.5 pr-4 text-left"
        :class="held ? `` : `ui-row-select cursor-pointer`"
        :style="{ paddingInlineStart: `${inset}rem` }"
        :data-copy-item="item.id"
    >
        <Checkbox
            binary
            :model-value="tick === `on` && !held"
            :indeterminate="tick === `some`"
            :disabled="held"
            :aria-label="item.label"
            @update:model-value="emit(`press`)"
        />
        <!-- What cannot be taken is faded, and why it cannot never is. -->
        <AppMark v-if="item.mark" :mark="item.mark" :name="item.label" :size="20" :class="faded" />
        <span v-else class="flex w-5 shrink-0 justify-center text-sm text-subtle" :class="faded"
            ><Icon :name="itemIcon(item)" aria-hidden="true"
        /></span>
        <span class="min-w-0 flex-1">
            <span class="flex min-w-0 items-baseline gap-2 max-md:flex-col max-md:gap-0" :class="faded">
                <span class="min-w-0 max-w-full truncate text-xs text-content pointer-coarse:whitespace-normal" v-tooltip.overflow="item.label">{{
                    item.label
                }}</span>
                <span
                    v-if="item.detail"
                    class="min-w-0 max-w-full truncate text-2xs text-subtle pointer-coarse:whitespace-normal"
                    v-tooltip.overflow="item.detail"
                    >{{ item.detail }}</span
                >
            </span>
            <span v-if="note" class="block text-2xs text-muted">{{ note }}</span>
        </span>
        <span class="shrink-0 text-2xs tabular-nums text-subtle">{{
            item.bytes === undefined || item.bytes === 0 ? `` : formatBytes(item.bytes)
        }}</span>
        <!-- The way into a folder, at the edge every row in the app keeps its chevron; the others keep its room. -->
        <span class="flex w-4 shrink-0 justify-center">
            <button
                v-if="item.expandable"
                type="button"
                :class="ui.iconButton({ size: `sm` })"
                :aria-expanded="open"
                :aria-label="t(`sandbox.copy.openFolder`, { name: item.label })"
                @click.prevent="emit(`toggle`)"
            >
                <Icon
                    :name="opening ? `spinner` : `chevron-right`"
                    :spin="opening"
                    class="text-2xs transition"
                    :class="open ? `rotate-90` : ``"
                    aria-hidden="true"
                />
            </button>
        </span>
    </component>
</template>
