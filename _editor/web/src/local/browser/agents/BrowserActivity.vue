<!-- WHAT AGENTS DID IN THIS BROWSER, newest first, behind a row of the Agents card (the app's browser/activity.rs). The reader's
     own browsing is never in it. -->
<script setup lang="ts">
import { formatAge, Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import type { LocalBrowserDone } from "../../../app/environments/localHost";
import { didWords } from "./agentActivity";
import { shownSite } from "./agentSites";

const { activity } = defineProps<{ activity: readonly LocalBrowserDone[] }>();
const emit = defineEmits<{ clear: [] }>();

const t = useT();
const open = ref(false);
// Whose agent, once there are several to tell apart.
const several = computed(() => new Set(activity.map(({ by }) => by)).size > 1);
const where = ({ site, by }: LocalBrowserDone): string =>
    [...(site === undefined ? [] : [shownSite(site)]), ...(several.value ? [by] : [])].join(` · `);
</script>

<template>
    <div class="flex items-center gap-1">
        <button
            type="button"
            class="-mx-1 flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-1 py-1 text-left text-xs text-content transition-colors hover:bg-content/5"
            :aria-expanded="open"
            @click="open = !open"
        >
            <Icon name="history" class="shrink-0 text-2xs text-muted" />
            <span class="min-w-0 flex-1 truncate">{{ t(`local.browser.activity`) }}</span>
            <Icon :name="open ? `chevron-down` : `chevron-right`" class="shrink-0 text-2xs text-subtle" />
        </button>
        <button
            v-if="open"
            type="button"
            :class="ui.iconButton({ size: `sm`, round: true }, `shrink-0`)"
            :aria-label="t(`ui.action.clear`)"
            :title="t(`ui.action.clear`)"
            @click="emit(`clear`)"
        >
            <Icon name="trash" class="text-2xs" />
        </button>
    </div>
    <ul v-if="open" class="flex max-h-64 flex-col gap-1.5 overflow-y-auto pt-1">
        <li v-for="(done, at) in activity" :key="`${done.at} ${at}`" class="flex flex-col" data-browser-done>
            <span class="flex items-center gap-2 text-xs" :class="done.ok ? `text-content` : `text-muted`">
                <Icon
                    :name="done.ok ? `check` : `times`"
                    class="shrink-0 text-2xs"
                    :class="done.ok ? `text-subtle` : `text-danger`"
                    role="img"
                    :aria-label="done.ok ? t(`local.browser.did.ok`) : t(`local.browser.did.refused`)"
                />
                <span class="min-w-0 flex-1 truncate" :title="didWords(done, t)">{{ didWords(done, t) }}</span>
                <span class="shrink-0 text-2xs text-subtle">{{ formatAge(done.at) }}</span>
            </span>
            <span v-if="where(done)" class="truncate pl-5 text-2xs text-muted">{{ where(done) }}</span>
        </li>
    </ul>
</template>
