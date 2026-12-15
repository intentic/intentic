<!-- The side panel's own presses, at the end of its bar after the tools of the tab on screen: the section beside or the
     middle filled, the tab into its own section, and the panel tucked away. Presentational: the panel
     decides which apply and answers each. A peek is kept by double-clicking its tab (SideStrip.vue), not from here. -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

const {
    fills,
    home,
    tuckable = false,
} = defineProps<{
    // Beside the chat: whether what was opened fills the middle now; undefined where there is no section to show beside.
    fills?: boolean | undefined;
    // The section the tab on screen opens in ("Open in Devices"); undefined where it has none.
    home?: string | undefined;
    // Never in a popped-out chat's window, which sizes its panel by itself.
    tuckable?: boolean;
}>();
const emit = defineEmits<{ split: []; home: []; tuck: [] }>();

const t = useT();
</script>

<template>
    <div class="flex shrink-0 items-center gap-0.5 px-1">
        <!-- The section the rail picked, back beside what was opened, or what was opened over all of the middle: the glyph draws
             the layout the press makes, the panel narrowed into the right-hand column (as every "open beside" draws it) or
             widened leftward over the section. -->
        <button
            v-if="fills !== undefined"
            type="button"
            :class="ui.iconButton({ size: `md` })"
            :aria-label="fills ? t(`shell.sidePanel.showSection`) : t(`shell.sidePanel.fillMiddle`)"
            v-tooltip.bottom="fills ? t(`shell.sidePanel.showSection`) : t(`shell.sidePanel.fillMiddle`)"
            @click="emit(`split`)"
        >
            <Icon :name="fills ? `layout-right` : `layout-left`" class="text-xs" />
        </button>
        <!-- Going to another place in the app, as every "open in" link draws it: not full screen's corners, which a tab's own
             tools may carry beside it (a computer's screen). -->
        <button
            v-if="home !== undefined"
            type="button"
            :class="ui.iconButton({ size: `md` })"
            :aria-label="t(`shell.sidePanel.openIn`, { section: home })"
            v-tooltip.bottom="{ title: t(`shell.sidePanel.openIn`, { section: home }) }"
            @click="emit(`home`)"
        >
            <Icon name="arrow-up-right" class="text-xs" />
        </button>
        <!-- Last, nearest the edge it folds into: the gesture the drag past the floor also makes. -->
        <button
            v-if="tuckable"
            type="button"
            :class="ui.iconButton({ size: `md` })"
            :aria-label="t(`shell.sidePanel.tuckAway`)"
            v-tooltip.bottom="{ title: t(`shell.sidePanel.tuckAway`), note: t(`shell.sidePanel.tuckAwayNote`) }"
            @click="emit(`tuck`)"
        >
            <Icon name="chevrons-right" class="text-xs" />
        </button>
    </div>
</template>
