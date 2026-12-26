<script setup lang="ts">
import type { IntenticOsSoundOutput } from "@intentic/sandbox-contract/schemas/intentic-os";
import { type IconName, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { LevelWords } from "./levelWords";
import { type Level, wheelVolumeOf } from "./soundCard";

// ONE LEVEL'S CONTROLS, the speaker's in the bar's sound panel (systemPanel/SoundPanel.vue) and both the speaker's and the
// microphone's in System settings (systemSettings/SoundPane.vue): how loud, on or off, and which speaker or microphone. The
// slider shows where it was left while the change is on its way; the wheel over it moves it too. The places are a list to
// press, not a drop-down: there are two or three, and switching is one press.

const t = useT();
const { level, icon, places, words } = defineProps<{
    level: Level;
    icon: IconName;
    places: readonly IntenticOsSoundOutput[];
    words: LevelWords;
}>();
const emit = defineEmits<{ volume: [value: number]; muted: [muted: boolean]; pick: [id: number] }>();

const pick = (id: number, current: boolean): void => {
    if (!current) {
        emit(`pick`, id);
    }
};
const slid = (event: Event): void => {
    // SAFETY: bound on the range input below, whose value is its number as text.
    emit(`volume`, Number((event.target as HTMLInputElement).value));
};
</script>

<template>
    <div class="flex flex-col gap-3">
        <!-- HOW LOUD: the press beside the slider turns it off and on; moving the slider turns it back on. -->
        <div class="flex items-center gap-3">
            <button
                type="button"
                :class="ui.iconButton({ size: `md`, on: level.muted }, `-ms-1.5`)"
                :aria-pressed="level.muted"
                :aria-label="level.muted ? words.unmute : words.mute"
                @click="emit(`muted`, !level.muted)"
            >
                <Icon :name="icon" />
            </button>
            <input
                type="range"
                min="0"
                max="100"
                step="1"
                :value="level.volume"
                data-panel-focus
                :aria-label="words.volume"
                :aria-valuetext="level.muted ? t(`desktop.os.sound.muted`) : t(`desktop.os.sound.percent`, { percent: level.volume })"
                class="ui-range min-w-0 flex-1"
                :style="{ '--ui-range-fill': `${level.volume}%` }"
                :class="level.muted && `opacity-50`"
                @input="slid"
                @wheel.prevent="(event) => emit(`volume`, wheelVolumeOf(level.volume, event.deltaY))"
            />
            <span class="w-10 shrink-0 text-right text-xs text-muted tabular-nums">{{
                level.muted ? t(`desktop.os.sound.muted`) : t(`desktop.os.sound.percent`, { percent: level.volume })
            }}</span>
        </div>

        <!-- WHERE: only where there is more than one place; the one in use is checked. -->
        <div v-if="places.length > 1" class="-mx-2 flex flex-col gap-0.5" role="radiogroup" :aria-label="words.places">
            <p class="px-2 pb-1 text-2xs text-subtle">{{ words.places }}</p>
            <button
                v-for="place in places"
                :key="place.id"
                type="button"
                role="radio"
                :aria-checked="place.default"
                class="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-overlay focus-visible:bg-overlay focus-visible:outline-none"
                :class="place.default ? `font-medium text-content` : `text-muted hover:text-content`"
                @click="pick(place.id, place.default)"
            >
                <span class="flex w-3.5 shrink-0 justify-center text-link"><Icon v-if="place.default" name="check" /></span>
                <span class="min-w-0 flex-1 truncate">{{ place.name }}</span>
            </button>
        </div>
    </div>
</template>
