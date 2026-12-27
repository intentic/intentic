<script setup lang="ts">
import { Icon, SegmentedControl, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { keyCap } from "@intentic/ui/keys";
import { computed } from "vue";
import { chooseCapture, leave, type ScreenScene, setCapture, type Sound } from "./capture";
import { PLATE } from "./plate";
import SandboxChip from "./SandboxChip.vue";

/* THE FEW THINGS TO SAY BEFORE A PART IS TAKEN, at the foot of the still screen: a picture or a video, all of a page, drawing
   on it first, the magnifier, the sandbox. Out of the way while a frame is being drawn. */

const { scene, goes, editFirst, magnified, away } = defineProps<{
    scene: ScreenScene;
    /** It goes into the sandbox too, by the press on it or by Ctrl. */
    goes: boolean;
    editFirst: boolean;
    magnified: boolean;
    away: boolean;
}>();
const emit = defineEmits<{ editFirst: [on: boolean]; magnified: [on: boolean]; whole: [] }>();

const t = useT();
const takes = computed(() => [
    { value: `picture` as const, label: t(`desktop.capture.picture`), icon: `image` as const },
    { value: `video` as const, label: t(`desktop.capture.video`), icon: `video` as const },
]);
const taken = computed({
    get: () => (scene.video ? `video` : `picture`),
    set: (is) => void setCapture({ video: is === `video` }),
});
const sounds: readonly { is: Sound; icon: `volume-off` | `volume-up` | `microphone` }[] = [
    { is: `none`, icon: `volume-off` },
    { is: `computer`, icon: `volume-up` },
    { is: `microphone`, icon: `microphone` },
];
</script>

<template>
    <div
        class="pointer-events-none absolute inset-x-0 bottom-6 flex justify-center px-4 transition-opacity duration-100"
        :class="{ 'opacity-0': away }"
    >
        <div
            class="flex items-center gap-1 rounded-xl p-1.5"
            :class="[PLATE, { 'pointer-events-auto': !away }]"
            role="toolbar"
            :aria-label="t(`desktop.capture.label`)"
        >
            <SegmentedControl v-model="taken" :options="takes" />
            <span class="mx-1 h-5 w-px bg-line" />
            <template v-if="scene.video">
                <button
                    v-for="sound in sounds"
                    :key="sound.is"
                    type="button"
                    :class="ui.iconButton({ size: `lg`, on: scene.sound === sound.is })"
                    :aria-label="t(`desktop.capture.sound.${sound.is}`)"
                    :aria-pressed="scene.sound === sound.is"
                    v-tooltip.top="t(`desktop.capture.sound.${sound.is}`)"
                    :data-test="`capture-sound-${sound.is}`"
                    @click="chooseCapture({ sound: sound.is })"
                >
                    <Icon :name="sound.icon" />
                </button>
            </template>
            <template v-else>
                <button
                    v-if="scene.tall"
                    type="button"
                    :class="ui.iconButton({ size: `lg` })"
                    :aria-label="t(`desktop.capture.wholePage`)"
                    v-tooltip.top="t(`desktop.capture.wholePage`)"
                    data-test="capture-whole"
                    @click="emit(`whole`)"
                >
                    <Icon name="page-tall" />
                </button>
                <button
                    type="button"
                    :class="ui.iconButton({ size: `lg`, on: editFirst })"
                    :aria-label="t(`desktop.capture.editFirst`)"
                    :aria-pressed="editFirst"
                    v-tooltip.top="{ title: t(`desktop.capture.editFirst`), keys: `E` }"
                    data-test="capture-edit-first"
                    @click="emit(`editFirst`, !editFirst)"
                >
                    <Icon name="pencil" />
                </button>
                <button
                    type="button"
                    :class="ui.iconButton({ size: `lg`, on: magnified })"
                    :aria-label="t(`desktop.capture.magnify`)"
                    :aria-pressed="magnified"
                    v-tooltip.top="{ title: t(`desktop.capture.magnify`), keys: `Z` }"
                    data-test="capture-magnify"
                    @click="emit(`magnified`, !magnified)"
                >
                    <Icon name="search-plus" />
                </button>
            </template>
            <template v-if="scene.sandboxes.length > 0">
                <span class="mx-1 h-5 w-px bg-line" />
                <SandboxChip
                    :sandboxes="scene.sandboxes"
                    :on="goes"
                    @toggle="setCapture({ also: !scene.also })"
                    @choose="chooseCapture({ sandbox: $event })"
                />
            </template>
            <span class="mx-1 h-5 w-px bg-line" />
            <button
                type="button"
                :class="ui.iconButton({ size: `lg` })"
                :aria-label="t(`ui.action.cancel`)"
                v-tooltip.top="{ title: t(`ui.action.cancel`), keys: keyCap(`escape`) }"
                data-test="capture-leave"
                @click="leave()"
            >
                <Icon name="times" />
            </button>
        </div>
    </div>
</template>
