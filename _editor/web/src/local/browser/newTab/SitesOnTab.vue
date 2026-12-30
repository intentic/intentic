<!-- The sites a new tab leads to: the ones this browser goes to most, and where it has been to few, some most people have a use
     for, each with a sign of what it is for until its own icon is known. -->
<script setup lang="ts">
import { Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { wantsNewTab } from "../../../features/browsers/bookmarks/bookmarkTree";
import { useSiteIcon } from "../../../features/browsers/siteInfo/siteIcons";
import type { SiteOnTab } from "./tabSites";

const { sites } = defineProps<{ sites: readonly SiteOnTab[] }>();
const emit = defineEmits<{ open: [url: string, newTab: boolean] }>();

const t = useT();
const iconOf = useSiteIcon();
</script>

<template>
    <nav class="flex flex-wrap justify-center gap-1" :aria-label="t(`local.browser.newTab.sites`)">
        <button
            v-for="site in sites"
            :key="site.url"
            type="button"
            class="ui-row-select flex w-24 flex-col items-center gap-1.5 rounded-xl px-1.5 py-2"
            v-tooltip.bottom="site.title"
            @click="(event) => emit(`open`, site.url, wantsNewTab(event))"
            @auxclick.middle="emit(`open`, site.url, true)"
        >
            <span :class="ui.disc({ plate: true, size: `lg` }, `uppercase`)">
                <img v-if="iconOf(site.url)" :src="iconOf(site.url)" alt="" class="size-4 object-contain" />
                <Icon v-else-if="site.icon" :name="site.icon" />
                <template v-else>{{ site.name.slice(0, 1) }}</template>
            </span>
            <span class="w-full truncate text-center text-2xs text-content">{{ site.name }}</span>
        </button>
    </nav>
</template>
