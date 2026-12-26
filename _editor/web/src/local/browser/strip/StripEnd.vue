<!-- THE STRIP'S RIGHT END: this computer and its reader, where every desktop keeps them, and the one place on the strip that
     never moves for a tab. Where the strip is the bar of a whole screen, first the system's own signs (systemEnd.ts);
     anywhere else the system's own bar says those. Then whose browser it is (BrowserYou.vue). First of all, there, the way to
     the private tabs and back, while there are any. -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import type { Component } from "vue";
import type { LocalBrowserRoster } from "../../../app/environments/localHost";
import BrowserYou from "./BrowserYou.vue";

const { roster, system, computer, privacy, panel } = defineProps<{
    roster: LocalBrowserRoster | undefined;
    /** The system's end, while the strip is the bar of a screen. */
    system: Component | undefined;
    /** This computer is what is in front. */
    computer: boolean;
    /** How many private tabs there are, and whether these are they; none where there are none. */
    privacy: { readonly count: number; readonly on: boolean } | undefined;
    /** What opens under one of the system's signs. */
    panel: Component | undefined;
}>();
const emit = defineEmits<{ go: [path: string]; passwords: []; leaveComputer: []; private: [] }>();
const t = useT();
const go = (path: string): void => emit(`go`, path);
</script>

<template>
    <div class="strip-end flex shrink-0 items-center gap-1 self-stretch px-1.5 pb-1">
        <button
            v-if="privacy"
            type="button"
            data-private
            :class="
                ui.textButton(
                    { tone: `quiet`, flush: true },
                    `h-(--icon-rail-tile-size) shrink-0 rounded-md px-1.5 hover:bg-overlay`,
                    privacy.on && `bg-overlay`,
                )
            "
            :aria-pressed="privacy.on"
            :aria-label="t(`local.browser.privateTabs`, { count: privacy.count }, privacy.count)"
            v-tooltip.bottom="t(`local.browser.private`)"
            @click="emit(`private`)"
        >
            <Icon name="eye-slash" class="text-sm" aria-hidden="true" />
            <span class="tabular-nums" aria-hidden="true">{{ privacy.count }}</span>
        </button>
        <component :is="system" v-if="system" :roster="roster" :computer="computer" :panel="panel" @go="go" @leave-computer="emit(`leaveComputer`)" />
        <BrowserYou v-if="roster" :roster="roster" @go="go" @passwords="emit(`passwords`)" />
    </div>
</template>

<style scoped>
.strip-end {
    --icon-rail-tile-size: calc(1.625rem / var(--ui-text-scale));
    --icon-rail-mark-size: calc(0.4375rem / var(--ui-text-scale));
}
</style>
