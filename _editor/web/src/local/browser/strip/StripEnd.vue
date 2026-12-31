<!-- THE STRIP'S RIGHT END: this computer and its reader, where every desktop keeps them, and the one place on the strip that
     never moves for a tab. Where the strip is the bar of a whole screen, first the system's own signs (systemEnd.ts);
     anywhere else the system's own bar says those, and what plays with them. Then whose browser it is (BrowserYou.vue). First of all, there, the way to
     the private tabs and back, while there are any. -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import type { Component } from "vue";
import type { LocalBrowserPlay, LocalBrowserPlaying, LocalBrowserRoster } from "../../../app/environments/localHost";
import BrowserYou from "./BrowserYou.vue";
import PlayingSign from "./PlayingSign.vue";

const { roster, system, privacy, playing, small, panel } = defineProps<{
    roster: LocalBrowserRoster | undefined;
    /** The system's end, while the strip is the bar of a screen. */
    system: Component | undefined;
    /** How many private tabs there are, and whether these are they; none where there are none. */
    privacy: { readonly count: number; readonly on: boolean } | undefined;
    /** What plays in the tabs, here and on the other monitors. */
    playing: readonly LocalBrowserPlaying[];
    /** Whether a film goes on in a small window as its tab is left; none where it cannot. */
    small: boolean | undefined;
    /** What opens under one of the system's signs. */
    panel: Component | undefined;
}>();
const emit = defineEmits<{
    go: [path: string];
    passwords: [];
    private: [];
    play: [id: number, does: LocalBrowserPlay];
    small: [on: boolean];
    tab: [id: number];
    look: [id: number];
}>();
const t = useT();
const go = (path: string): void => emit(`go`, path);
</script>

<template>
    <div class="strip-end flex shrink-0 items-center gap-1 self-stretch px-1.5">
        <PlayingSign
            v-if="system"
            :playing="playing"
            :small="small"
            @does="(id, does) => emit(`play`, id, does)"
            @small="(on) => emit(`small`, on)"
            @go="(id) => emit(`tab`, id)"
            @look="(id) => emit(`look`, id)"
        />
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
        <component :is="system" v-if="system" :roster="roster" :panel="panel" @go="go" />
        <BrowserYou v-if="roster" :roster="roster" @go="go" @passwords="emit(`passwords`)" />
    </div>
</template>

<style scoped>
.strip-end {
    --icon-rail-tile-size: calc(1.625rem / var(--ui-text-scale));
    --icon-rail-mark-size: calc(0.4375rem / var(--ui-text-scale));
}
</style>
