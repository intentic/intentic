<!-- THE SANDBOX IS HEARING ONE OF THE OWNER'S COMPUTERS: a tile at the rail's foot, there only while a listening session
     runs or a program here reads a computer's sound raw, with the red light a microphone wears while it is on. Its hover
     card says what is heard ("Listening", then `rog — Speakers` per source, several counted in its accessible name); a
     press opens the sessions themselves, each with its Stop (features/sandbox/audio/ListeningPanel.vue). Live from the
     sandbox's `audio.watch` stream (listeningWatch.ts), never on a clock. Standing state of this one sandbox, so it flies
     into the bookmark with the other tools when the rail unrolls. -->
<script setup lang="ts">
import { ResponsiveOverlay, type Tip } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import ListeningPanel from "../../../features/sandbox/audio/ListeningPanel.vue";
import { hearingsOf, hearingSummary } from "../../../models/sandbox/audio/hearing";
import { useListening } from "../../../models/sandbox/audio/listeningWatch";
import ToolTile from "./ToolTile.vue";

const t = useT();
const frame = useListening();
const hearings = computed(() => hearingsOf(frame.value));
const title = computed(() => t(`sandbox.listening.title`));
const tip = computed<Tip>(() => ({ title: title.value, tone: `danger`, rows: hearings.value.map((hearing) => ({ label: hearing.device, value: hearing.label })) }));
const aria = computed(() => t(`sandbox.listening.aria`, { what: hearingSummary(hearings.value) }));

const open = ref(false);
const tile = ref<{ $el?: unknown }>();
const anchor = computed(() => (tile.value?.$el instanceof HTMLElement ? tile.value.$el : undefined));
</script>

<template>
    <template v-if="hearings.length > 0">
        <ToolTile
            ref="tile"
            section="listening"
            icon="waveform"
            :aria="aria"
            :tip="tip"
            :active="open"
            dot="recording"
            rail-key="tool:listening"
            rail-into="sections"
            @press="open = !open"
        />
        <ResponsiveOverlay v-model="open" :anchor="anchor" side="right" cross="end" :header="title" titled panel-class="w-[28rem] max-w-[calc(100vw-2rem)] p-2">
            <ListeningPanel :hearings="hearings" @leave="open = false" />
        </ResponsiveOverlay>
    </template>
</template>
