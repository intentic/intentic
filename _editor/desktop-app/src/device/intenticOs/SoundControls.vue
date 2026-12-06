<script setup lang="ts">
import { Notice, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { pickSoundOutput, setMuted, setVolume, sound, soundError, soundOutputs } from "./settings";
import { volumeIconOf, wheelVolumeOf } from "./soundCard";

// THE SOUND'S CONTROLS, drawn the same on This computer's Sound card (SoundCard.vue) and in the system bar's sound panel
// (osPanel/SoundPanel.vue): how loud, sound on or off, and which speaker or headphones it plays on. The slider is sent
// once it rests and shows where it was left meanwhile; the wheel over it moves it too. The places it can play are a list
// to press, not a drop-down: there are two or three, and switching is one press.

const t = useT();

const outputs = computed(() => soundOutputs.value?.outputs ?? []);
const pick = (id: number, current: boolean): void => {
    if (!current) {
        void pickSoundOutput(id);
    }
};
const slid = (event: Event): void => {
    // SAFETY: bound on the range input below, whose value is its number as text.
    setVolume(Number((event.target as HTMLInputElement).value));
};
const wheeled = (event: WheelEvent): void => {
    if (sound.value !== undefined) {
        setVolume(wheelVolumeOf(sound.value.volume, event.deltaY));
    }
};
</script>

<template>
    <div v-if="sound" class="flex flex-col gap-3">
        <!-- HOW LOUD: the press beside the slider turns the sound off and on; moving the slider turns it back on. -->
        <div class="flex items-center gap-3">
            <button
                type="button"
                :class="ui.iconButton({ size: `md`, on: sound.muted })"
                :aria-pressed="sound.muted"
                :aria-label="sound.muted ? t(`desktop.os.sound.unmute`) : t(`desktop.os.sound.mute`)"
                @click="setMuted(!sound.muted)"
            >
                <Icon :name="volumeIconOf(sound)" />
            </button>
            <input
                type="range"
                min="0"
                max="100"
                step="1"
                :value="sound.volume"
                data-panel-focus
                :aria-label="t(`desktop.os.sound.volume`)"
                :aria-valuetext="sound.muted ? t(`desktop.os.sound.muted`) : t(`desktop.os.sound.percent`, { percent: sound.volume })"
                class="min-w-0 flex-1 cursor-pointer accent-primary-600"
                :class="sound.muted && `opacity-50`"
                @input="slid"
                @wheel.prevent="wheeled"
            />
            <span class="w-10 shrink-0 text-right text-xs text-muted tabular-nums">{{
                sound.muted ? t(`desktop.os.sound.muted`) : t(`desktop.os.sound.percent`, { percent: sound.volume })
            }}</span>
        </div>

        <!-- WHERE IT PLAYS: only where there is more than one place; the one in use is checked. -->
        <div v-if="outputs.length > 1" class="flex flex-col gap-0.5" role="radiogroup" :aria-label="t(`desktop.os.sound.playsOn`)">
            <p class="pb-1 text-2xs text-subtle">{{ t(`desktop.os.sound.playsOn`) }}</p>
            <button
                v-for="output in outputs"
                :key="output.id"
                type="button"
                role="radio"
                :aria-checked="output.default"
                class="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-overlay focus-visible:bg-overlay focus-visible:outline-none"
                :class="output.default ? `font-medium text-content` : `text-muted hover:text-content`"
                @click="pick(output.id, output.default)"
            >
                <span class="flex w-3.5 shrink-0 justify-center text-link"><Icon v-if="output.default" name="check" /></span>
                <span class="min-w-0 flex-1 truncate">{{ output.name }}</span>
            </button>
        </div>

        <Notice v-if="soundError" tone="warning" class="text-2xs" :dismiss-label="t(`ui.action.dismiss`)" @dismiss="soundError = undefined">
            <span class="block font-medium">{{ t(`desktop.os.sound.didntChange`) }}</span>
            <span class="mt-0.5 block font-mono break-words">{{ soundError }}</span>
        </Notice>
    </div>
</template>
