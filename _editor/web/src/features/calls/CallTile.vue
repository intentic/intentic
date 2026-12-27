<!-- One picture of a call where the stage put it: a person's camera, or their face while it is off, or a screen they share. -->
<script setup lang="ts">
import { Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, shallowRef, useTemplateRef, watch } from "vue";
import { onScreen } from "../../workbench/window/onScreen";
import type { StageTile } from "./stageTiles";
import { type Box, fillsTile, linesDrawn, type Room } from "./tileLayout";
import { useVoice } from "./voices";
import VoiceFace from "./VoiceFace.vue";

const { tile, box, named } = defineProps<{
    tile: StageTile;
    box: Box;
    /** Who it is is said on it: not where the stage's own head says it already. */
    named: boolean;
    /** A press makes it large, or, large, puts it back among the others. */
    press?: string | undefined;
}>();
const emit = defineEmits<{ press: []; drawn: [lines: number] }>();
const t = useT();

const element = useTemplateRef<HTMLElement>(`element`);
const video = useTemplateRef<HTMLVideoElement>(`video`);
useVoice(element, () => (tile.kind === `face` ? tile.link : undefined));

// What the picture itself measures, which is known once the first of it is here; its face stands until then.
const picture = shallowRef<Room>();
const measure = (): void => {
    const from = video.value;
    picture.value = from === null || from.videoWidth === 0 ? undefined : { width: from.videoWidth, height: from.videoHeight };
};
watch(
    [video, () => tile.stream],
    ([into, stream]) => {
        picture.value = undefined;
        if (into !== null && stream !== undefined) {
            into.srcObject = stream;
            // refused for a picture taken away before it began, which has nothing left to play.
            void into.play().catch(() => undefined);
        }
    },
    { flush: `post` },
);

// A screen is read, edge to edge; a camera may lose its own edges to fill its tile.
const fills = computed(() => tile.kind === `face` && (tile.own || picture.value === undefined || fillsTile(picture.value, box)));
const lines = computed(() => (tile.stream === undefined || !onScreen.value ? 0 : linesDrawn(picture.value ?? { width: 0, height: 0 }, box, fills.value)));
// In the screen's own dots, and in steps, so a stage being resized does not ask for every size on the way.
watch(lines, (now) => emit(`drawn`, now === 0 ? 0 : Math.ceil((now * globalThis.devicePixelRatio) / 60) * 60), { immediate: true });
onBeforeUnmount(() => emit(`drawn`, 0));

const faceSize = computed(() => Math.round(Math.max(28, Math.min(144, Math.min(box.width, box.height) * 0.36))));
const roomy = computed(() => box.height > 150 && box.width > 150);
</script>

<template>
    <div
        ref="element"
        class="group/voice absolute overflow-hidden rounded-xl transition-[left,top,width,height] duration-(--motion-base) ease-smooth"
        :class="tile.kind === `screen` ? `bg-black` : tile.own ? `bg-card shadow-lg` : `bg-card`"
        :style="{ left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` }"
        :data-tile="tile.key"
    >
        <div v-if="picture === undefined && tile.kind === `face`" class="flex size-full flex-col items-center justify-center gap-4">
            <VoiceFace :size="faceSize" :look="tile.look" :link="tile.link" />
            <p v-if="roomy && tile.standing !== undefined" class="text-sm text-muted" role="status">{{ t(tile.standing) }}</p>
        </div>
        <video
            v-if="tile.stream !== undefined"
            ref="video"
            class="absolute inset-0 size-full"
            :class="[fills ? `object-cover` : `object-contain`, tile.mirrored && `-scale-x-100`, picture === undefined && `opacity-0`]"
            autoplay
            muted
            playsinline
            disablepictureinpicture
            @resize="measure"
            @loadeddata="measure"
        />
        <!-- Whoever is speaking, said round their picture as it is round a face. -->
        <span
            v-if="picture !== undefined && tile.kind === `face` && !tile.own"
            class="pointer-events-none absolute inset-0 rounded-[inherit] border-3 border-primary-500 opacity-[calc(var(--voice,0)*1.6)] transition-opacity duration-150 motion-reduce:opacity-0 motion-reduce:group-data-speaks/voice:opacity-100"
        />
        <button v-if="press !== undefined" type="button" class="absolute inset-0 cursor-pointer rounded-[inherit] -outline-offset-2" :aria-label="press" @click="emit(`press`)" />
        <Icon v-if="tile.own && press !== undefined" name="sync" class="pointer-events-none absolute top-2 right-2 text-white drop-shadow" />
        <p v-if="named || tile.silent || (picture !== undefined && tile.standing !== undefined)" class="pointer-events-none absolute bottom-2 left-2 flex max-w-[calc(100%-1rem)]">
            <span :class="ui.overlayChip(`min-w-0 items-center border-transparent bg-canvas/85 text-content backdrop-blur-sm`)">
                <Icon v-if="tile.silent" name="microphone-off" class="shrink-0 text-2xs" />
                <span v-if="named" class="truncate">{{ tile.look.name }}</span>
                <span v-if="picture !== undefined && tile.standing !== undefined" class="shrink-0 text-warning">{{ t(tile.standing) }}</span>
            </span>
        </p>
    </div>
</template>
