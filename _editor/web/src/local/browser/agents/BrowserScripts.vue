<!-- THE SCRIPTS AGENTS WROTE FOR THIS BROWSER, in the Agents card: where each runs, or why it does not, its switch, its code
     and its end (the app's browser/scripts.rs). -->
<script setup lang="ts">
import { Icon, ToggleSwitch, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { LocalBrowserScript } from "../../../app/environments/localHost";
import { shownSite } from "./agentSites";

const { scripts } = defineProps<{ scripts: readonly LocalBrowserScript[] }>();
const emit = defineEmits<{ read: [script: LocalBrowserScript]; turn: [id: string, on: boolean]; remove: [id: string] }>();

const t = useT();
// The switch says it for one the reader turned off, and the card's own for all of them while agents are paused.
const under = ({ stopped, lastError, sites }: LocalBrowserScript): { readonly text: string; readonly wrong: boolean } => {
    const site = shownSite(stopped?.site ?? ``);
    switch (stopped?.why) {
        case `agent`:
            return { text: t(`local.browser.scripts.offByAgent`), wrong: false };
        case `site`:
            return { text: t(`local.browser.scripts.siteOff`, { site }), wrong: true };
        case `readOnly`:
            return { text: t(`local.browser.scripts.siteReadOnly`, { site }), wrong: true };
        default:
            return lastError === null ? { text: sites.map(shownSite).join(`, `), wrong: false } : { text: lastError, wrong: true };
    }
};
</script>

<template>
    <div class="flex flex-col gap-1">
        <div v-for="script in scripts" :key="script.id" class="group/row flex items-center gap-1" data-browser-script>
            <button
                type="button"
                class="flex min-w-0 flex-1 cursor-pointer flex-col text-left"
                :class="script.on ? `` : `opacity-60`"
                @click="emit(`read`, script)"
            >
                <span class="flex items-center gap-2 text-xs text-content">
                    <Icon name="code" class="shrink-0 text-2xs text-muted" />
                    <span class="min-w-0 truncate" :title="script.name">{{ script.name }}</span>
                </span>
                <span class="truncate pl-5 text-2xs" :class="under(script).wrong ? `text-warning` : `text-muted`" :title="under(script).text">
                    {{ under(script).text.split(`\n`, 1)[0] }}
                </span>
            </button>
            <button
                type="button"
                :class="ui.iconButton({ size: `sm`, round: true }, `opacity-0 focus-visible:opacity-100 group-hover/row:opacity-100`)"
                :aria-label="`${t(`ui.action.remove`)}: ${script.name}`"
                :title="t(`ui.action.remove`)"
                @click="emit(`remove`, script.id)"
            >
                <Icon name="trash" class="text-2xs" />
            </button>
            <ToggleSwitch :model-value="script.on" :aria-label="script.name" @update:model-value="(on: boolean) => emit(`turn`, script.id, on)" />
        </div>
    </div>
</template>
