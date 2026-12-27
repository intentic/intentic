<!-- The call put away on a desktop, as a card of the notices' lane: whoever is worth looking at now, over its one line. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, useTemplateRef, watch } from "vue";
import type { CallLink } from "../../models/calls/callLink";
import { useCalls } from "../../models/calls/useCalls";
import CallLine from "./CallLine.vue";
import { draws } from "./pictures";

const t = useT();
const { current, spread } = useCalls();

// A screen before a face: it is what the call is about while it is up.
const shown = computed((): { readonly link: CallLink; readonly kind: `camera` | `screen` } | undefined => {
    const people = current.value?.session.people.value.filter((person) => person.state === `connected`) ?? [];
    const screen = people.find((person) => person.shows.screen)?.link;
    const face = people.find((person) => person.shows.camera)?.link;
    return screen !== undefined ? { link: screen, kind: `screen` } : face !== undefined ? { link: face, kind: `camera` } : undefined;
});
const video = useTemplateRef<HTMLVideoElement>(`video`);
const LINES = 240;
let told: { readonly link: CallLink; readonly kind: `camera` | `screen` } | undefined;
const tell = (next: typeof told): void => {
    if (told !== undefined) {
        draws(told.link, `card`, told.kind, 0);
    }
    told = next;
    if (next !== undefined) {
        draws(next.link, `card`, next.kind, LINES);
    }
};
watch(
    [video, () => shown.value?.link, () => shown.value?.kind],
    ([into]) => {
        const now = shown.value;
        tell(now);
        if (into !== null && now !== undefined) {
            into.srcObject = now.kind === `screen` ? now.link.screen : now.link.person;
            // refused for a picture taken away before it began, which has nothing left to play.
            void into.play().catch(() => undefined);
        }
    },
    { immediate: true, flush: `post` },
);
onBeforeUnmount(() => tell(undefined));
</script>

<template>
    <div v-if="current !== undefined" class="w-full sm:w-80" data-call-card>
        <button v-if="shown !== undefined" type="button" class="block aspect-video w-full cursor-pointer overflow-hidden rounded-t-xl bg-black" :aria-label="t(`calls.open`)" @click="spread = true">
            <video ref="video" class="size-full" :class="shown.kind === `screen` ? `object-contain` : `object-cover`" autoplay muted playsinline disablepictureinpicture />
        </button>
        <CallLine :call="current" />
    </div>
</template>
