<!-- The side panel's own presses, at the end of its bar after the tools of the tab on screen: keep the peek, the section
     beside or the middle filled, the tab into its own section, and the panel tucked away. Presentational: the panel
     decides which apply and answers each. -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

const {
    keepable = false,
    fills,
    home,
    tuckable = false,
} = defineProps<{
    // The tab on screen is a peek, drawn italic until kept.
    keepable?: boolean;
    // Beside the chat: whether what was opened fills the middle now; undefined where there is no section to show beside.
    fills?: boolean | undefined;
    // The section the tab on screen opens in ("Open in Devices"); undefined where it has none.
    home?: string | undefined;
    // Never in a popped-out chat's window, which sizes its panel by itself.
    tuckable?: boolean;
}>();
const emit = defineEmits<{ keep: []; split: []; home: []; tuck: [] }>();

const t = useT();
</script>

<template>
    <div class="flex shrink-0 items-center gap-0.5 px-1">
        <button
            v-if="keepable"
            type="button"
            :class="ui.iconButton({ size: `md` })"
            :aria-label="t(`ui.action.keepOpen`)"
            v-tooltip.bottom="{ title: t(`ui.action.keepOpen`), note: t(`shell.sidePanel.doubleClickToKeep`) }"
            @click="emit(`keep`)"
        >
            <Icon name="pin" class="text-xs" />
        </button>
        <!-- The section the rail picked, back beside what was opened, or what was opened over all of the middle. -->
        <button
            v-if="fills !== undefined"
            type="button"
            :class="ui.iconButton({ size: `md` })"
            :aria-label="t(`shell.sidePanel.showSection`)"
            :aria-pressed="!fills"
            v-tooltip.bottom="fills ? t(`shell.sidePanel.showSection`) : t(`shell.sidePanel.fillMiddle`)"
            @click="emit(`split`)"
        >
            <Icon name="split-columns" class="text-xs" />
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
