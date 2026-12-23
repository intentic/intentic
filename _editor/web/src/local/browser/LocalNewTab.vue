<!-- A new tab: the sites this browser goes to most, a tile each, and nothing before there are any. The address bar above
     has the keyboard. -->
<script setup lang="ts">
import { OWN_BROWSING_PROFILE } from "@intentic/sandbox-contract/schemas/browsing";
import { Icon } from "@intentic/ui";
import { computed, onMounted, ref } from "vue";
import { wantsNewTab } from "../../features/browsers/bookmarks/bookmarkTree";
import { useBrowsingHistory } from "../../features/browsers/omnibox/useBrowsingHistory";
import { useSiteIcon } from "../../features/browsers/siteInfo/siteIcons";
import { frequentSites } from "./localTabs";

const emit = defineEmits<{ open: [url: string, newTab: boolean] }>();

const iconOf = useSiteIcon();
const { history, refresh } = useBrowsingHistory(ref(OWN_BROWSING_PROFILE));
onMounted(() => void refresh());
const sites = computed(() => frequentSites(history.value.entries));
</script>

<template>
    <div class="absolute inset-0 flex justify-center overflow-y-auto p-6">
        <div class="my-auto flex w-full max-w-xl flex-wrap justify-center gap-2">
            <!-- Only once there are known to be none: it would blink before the tiles each time. -->
            <Icon v-if="history.loaded && sites.length === 0" name="browsers" class="text-3xl text-subtle" />
            <button
                v-for="site in sites"
                :key="site.host"
                type="button"
                class="flex w-32 cursor-pointer flex-col items-center gap-2 rounded-xl px-2 py-3 transition-colors hover:bg-content/5"
                v-tooltip.bottom="site.title"
                @click="(event) => emit(`open`, site.url, wantsNewTab(event))"
                @auxclick.middle="emit(`open`, site.url, true)"
            >
                <span class="flex size-10 items-center justify-center rounded-full bg-overlay text-sm text-muted uppercase">
                    <img v-if="iconOf(site.url)" :src="iconOf(site.url)" alt="" class="size-5 object-contain" />
                    <template v-else>{{ site.host.slice(0, 1) }}</template>
                </span>
                <span class="w-full truncate text-center text-xs text-muted">{{ site.host }}</span>
            </button>
        </div>
    </div>
</template>
