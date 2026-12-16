<!-- THE SANDBOX IS SENSING ONE OF THE OWNER'S COMPUTERS: a tile at the rail's foot, there only while something here hears a
     computer's sound or sees through its camera (a listening or watching session, a program reading one raw, this window's
     own camera preview), with the red light a microphone or a camera wears while it is on. Its glyph is the waveform while
     anything is heard, the camera while only a camera is open. Its hover card says what (its title, then `rog — Speakers`,
     `rog — ASUS FHD webcam` per source, several counted in its accessible name); a press opens them all in one place, each
     with its Stop (features/sandbox/audio/ListeningPanel.vue, features/sandbox/camera/WatchingPanel.vue). Live from the
     sandbox's `audio.watch` and `camera.watch` streams (listeningWatch.ts, watchingWatch.ts), never on a clock. Standing
     state of this one sandbox, so it flies into the bookmark with the other tools when the rail unrolls. No words on the
     rail itself: they are the hover card's.
     ON INTENTIC OS'S SCREEN it stands in the system bar instead, beside the clock and the name of the place the screen is
     in (`place="bar"`, shell/os/OsBar.vue), where a computer shows a microphone or a camera in use: the screen's own
     privacy light, where the eye goes without deciding to (2026-12-16, the owner agreeing to the audit of the bar). The
     same glyph in the light's red, the same hover card, and its panel under it. -->
<script setup lang="ts">
import { ResponsiveOverlay, type Tip, ui } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import ListeningPanel from "../../../features/sandbox/audio/ListeningPanel.vue";
import WatchingPanel from "../../../features/sandbox/camera/WatchingPanel.vue";
import { hearingName, hearingsOf } from "../../../models/sandbox/audio/hearing";
import { useListening } from "../../../models/sandbox/audio/listeningWatch";
import { ownPreviews } from "../../../models/sandbox/camera/cameraPreview";
import { seeingName, seeingsOf } from "../../../models/sandbox/camera/seeing";
import { useWatching } from "../../../models/sandbox/camera/watchingWatch";
import ToolTile from "./ToolTile.vue";

const { place = `rail` } = defineProps<{ place?: `rail` | `bar` }>();

const t = useT();
const heard = useListening();
const seen = useWatching();
const hearings = computed(() => hearingsOf(heard.value));
const seeings = computed(() => seeingsOf(seen.value, ownPreviews.value));
const both = computed(() => hearings.value.length > 0 && seeings.value.length > 0);
const title = computed(() => {
    if (both.value) {
        return t(`sandbox.sensing.title`);
    }
    return hearings.value.length > 0 ? t(`sandbox.listening.title`) : t(`sandbox.watching.title`);
});
const rows = computed(() => [
    ...hearings.value.map((hearing) => ({ label: hearing.device, value: hearing.label })),
    ...seeings.value.map((seeing) => ({ label: seeing.device, value: seeing.label })),
]);
const tip = computed<Tip>(() => ({ title: title.value, tone: `danger`, rows: rows.value }));
// The one source by name, several as a count.
const what = computed(() => {
    const names = [...hearings.value.map((hearing) => hearingName(hearing)), ...seeings.value.map((seeing) => seeingName(seeing))];
    const [only] = names;
    return only !== undefined && names.length === 1 ? only : t(`sandbox.sensing.count`, { count: names.length }, names.length);
});
const aria = computed(() => t(`sandbox.sensing.aria`, { title: title.value, what: what.value }));

const open = ref(false);
const tile = ref<{ $el?: unknown }>();
const sign = ref<HTMLButtonElement | null>(null);
const anchor = computed(() => (place === `bar` ? (sign.value ?? undefined) : tile.value?.$el instanceof HTMLElement ? tile.value.$el : undefined));
</script>

<template>
    <template v-if="hearings.length > 0 || seeings.length > 0">
        <button
            v-if="place === `bar`"
            ref="sign"
            type="button"
            :class="
                ui.textButton(
                    { tone: `danger`, flush: true },
                    `h-(--icon-rail-tile-size) shrink-0 rounded-md px-1.5 hover:bg-overlay`,
                    open && `bg-overlay`,
                )
            "
            :aria-label="aria"
            :aria-expanded="open"
            aria-haspopup="dialog"
            v-tooltip.bottom="!open && tip"
            data-os-sensing
            @click="open = !open"
        >
            <Icon :name="hearings.length > 0 ? `waveform` : `camera`" class="text-sm" aria-hidden="true" />
        </button>
        <ToolTile
            v-else
            ref="tile"
            section="listening"
            :icon="hearings.length > 0 ? `waveform` : `camera`"
            :aria="aria"
            :tip="tip"
            :active="open"
            dot="recording"
            rail-key="tool:listening"
            rail-into="sections"
            @press="open = !open"
        />
        <ResponsiveOverlay
            v-model="open"
            :anchor="anchor"
            :side="place === `bar` ? `bottom` : `right`"
            :cross="place === `bar` ? `center` : `end`"
            :header="title"
            titled
            panel-class="w-[28rem] max-w-[calc(100vw-2rem)] p-2"
        >
            <div class="flex flex-col gap-3">
                <ListeningPanel v-if="hearings.length > 0" :hearings="hearings" :label="both ? t(`sandbox.listening.title`) : undefined" @leave="open = false" />
                <WatchingPanel v-if="seeings.length > 0" :seeings="seeings" :label="both ? t(`sandbox.watching.title`) : undefined" @leave="open = false" />
            </div>
        </ResponsiveOverlay>
    </template>
</template>
