<!-- The two places a thing can go from a panel over the page, each by the picture its rows have at their end. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { isApplePlatform } from "@intentic/ui/keys";
import { formatChord } from "../../../workbench/commands/keybindings";
import PlaceGlyph from "./PlaceGlyph.vue";
import type { Place } from "./useOpener";

defineProps<{
    /** What is in front is a new tab, which it takes the place of. */
    kept: boolean;
    beside: Place | undefined;
    /** It would go beside if it were pressed now. */
    lit: boolean;
}>();

const t = useT();
const isMac = isApplePlatform();
</script>

<template>
    <span class="flex items-center gap-1.5 whitespace-nowrap">
        <PlaceGlyph class="text-xs" />
        {{ kept ? t(`local.browser.opener.here`) : t(`browsers.browsers.newTab`) }}
        <kbd class="ui-keycap pointer-coarse:hidden">{{ formatChord(`enter`, isMac) }}</kbd>
    </span>
    <span v-if="beside" class="flex items-center gap-1.5 whitespace-nowrap transition-colors" :class="lit ? `text-link` : ``" data-beside>
        <PlaceGlyph class="text-xs" :columns="beside.columns" :at="beside.at" />
        {{ t(`local.browser.opener.beside`) }}
        <kbd class="ui-keycap pointer-coarse:hidden">{{ formatChord(`shift+enter`, isMac) }}</kbd>
    </span>
    <span v-else-if="!kept" class="text-subtle">{{ t(`local.browser.opener.noRoom`) }}</span>
</template>
