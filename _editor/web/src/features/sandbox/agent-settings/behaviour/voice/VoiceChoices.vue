<!-- The voices one language can be given, each heard where it stands and picked by its name: listen down the list, then choose.
     The panel a language's voice opens (VoiceList.vue). -->
<script setup lang="ts">
import type { VoiceId } from "@intentic/sandbox-contract/schemas/voice";
import { Icon, SectionHeader } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, onMounted, ref, useTemplateRef } from "vue";
import type { VoicePreview } from "./useVoicePreview";
import { downloadSize, type LanguageVoices, sharedDownload, type VoiceChoice, type VoiceGroup } from "./voiceChoices";
import VoicePlay from "./VoicePlay.vue";

const { language, label, voices, preview, playable } = defineProps<{
    language: string;
    /** What the list is of, for assistive tech: the language's name. */
    label: string;
    voices: LanguageVoices;
    preview: VoicePreview;
    playable: (voice: VoiceId) => boolean;
}>();
const emit = defineEmits<{ pick: [voice: VoiceId] }>();

const t = useT();

const shared = computed(() => sharedDownload(voices.groups));
const trouble = computed(() => preview.troubleOf(language));

const about = (voice: VoiceChoice, { sorted }: VoiceGroup): string =>
    [sorted ? undefined : voice.about, voice.id === voices.usual ? t(`sandbox.agentVoice.usual`) : undefined].filter((part) => part !== undefined).join(` · `);

// What stands at the row's end: the wait while it is asked to speak, else what its first word would download. One place, so
// neither moves the names.
const asked = (voice: VoiceChoice): boolean => preview.stageOf(language, voice.id) !== `idle`;
const fetches = (voice: VoiceChoice): string | undefined =>
    voice.download === undefined || shared.value !== undefined ? undefined : downloadSize(voice.download.bytes);

// ---- the keyboard ----

// One row is on the tab order, with both its controls: the arrows go down a column, so a reader can hold on the play
// buttons and listen from voice to voice, or on the names.
const list = useTemplateRef<HTMLElement>(`list`);
const cursor = ref(voices.now?.id);
type Column = `play` | `name`;
const controls = (column: Column): HTMLElement[] => [...(list.value?.querySelectorAll<HTMLElement>(`[data-column="${column}"]`) ?? [])];
const focus = (column: Column, at: number): void => {
    const all = controls(column);
    all[(at + all.length) % all.length]?.focus();
};
const onKey = (event: KeyboardEvent): void => {
    const from = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>(`[data-column]`) : null;
    if (from === null) {
        return;
    }
    const column: Column = from.dataset[`column`] === `play` ? `play` : `name`;
    const at = controls(column).indexOf(from);
    switch (event.key) {
        case `ArrowDown`:
            focus(column, at + 1);
            break;
        case `ArrowUp`:
            focus(column, at - 1);
            break;
        case `ArrowLeft`:
            focus(`play`, at);
            break;
        case `ArrowRight`:
            focus(`name`, at);
            break;
        default:
            return;
    }
    event.preventDefault();
};

// Opens on the voice it is on, which a long list has further down, with the ones around it in sight.
onMounted(async () => {
    await nextTick();
    const chosen = list.value?.querySelector<HTMLElement>(`[aria-checked="true"]`);
    chosen?.scrollIntoView({ block: `center` });
    chosen?.focus({ preventScroll: true });
});
</script>

<template>
    <div class="flex min-h-0 min-w-0 flex-col">
        <!-- In a phone's sheet the sheet is the scroller, as it is for every list picked from there (PickerPanel). -->
        <div ref="list" role="radiogroup" :aria-label="label" class="min-h-0 py-1 md:max-h-80 md:overflow-y-auto" @keydown="onKey">
            <template v-for="(group, index) in voices.groups" :key="group.label ?? index">
                <SectionHeader v-if="group.label !== undefined" :label="group.label" density="dense" class="px-3 pb-1 pt-2" />
                <div
                    v-for="voice in group.voices"
                    :key="voice.id"
                    class="ui-row-select flex items-center gap-2.5 pl-2 pr-3 max-md:gap-3 max-md:rounded-lg"
                    :class="{ 'ui-row-select-on': voice.id === voices.now?.id }"
                    :data-voice="voice.id"
                    @focusin="cursor = voice.id"
                >
                    <VoicePlay
                        :stage="preview.stageOf(language, voice.id)"
                        :percent="preview.percent.value"
                        :voice="voice.name"
                        :disabled="!playable(voice.id)"
                        :tabindex="voice.id === cursor ? 0 : -1"
                        data-column="play"
                        @click="preview.toggle(language, voice.id)"
                    />
                    <button
                        type="button"
                        role="radio"
                        :aria-checked="voice.id === voices.now?.id"
                        :tabindex="voice.id === cursor ? 0 : -1"
                        data-column="name"
                        class="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-sm py-2 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary-500 max-md:min-h-12"
                        @click="emit(`pick`, voice.id)"
                    >
                        <span class="flex min-w-0 flex-1 items-baseline gap-2">
                            <span class="truncate text-sm text-content md:text-xs" data-select-title>{{ voice.name }}</span>
                            <span class="min-w-0 truncate text-2xs text-subtle">{{ about(voice, group) }}</span>
                        </span>
                        <span v-if="asked(voice)" role="status" class="shrink-0 text-2xs tabular-nums text-muted">{{ preview.wait.value }}</span>
                        <span v-else-if="fetches(voice) !== undefined" class="flex shrink-0 items-center gap-1 text-2xs tabular-nums text-subtle">
                            <Icon name="download" class="text-3xs" :aria-label="t(`ui.action.download`)" />{{ fetches(voice) }}
                        </span>
                        <!-- Its place is held in every row, so what stands before it lines up down the list. -->
                        <Icon name="check" class="shrink-0 text-2xs text-accent" :class="{ invisible: voice.id !== voices.now?.id }" aria-hidden="true" />
                    </button>
                </div>
            </template>
        </div>
        <p v-if="trouble !== undefined" role="alert" class="flex items-center gap-2 border-t border-line-subtle px-3 py-2 text-2xs text-muted">
            <Icon name="exclamation-triangle" class="shrink-0 text-warning" aria-hidden="true" />{{ trouble }}
        </p>
        <p v-else-if="shared !== undefined" class="border-t border-line-subtle px-3 py-2 text-2xs text-subtle">
            {{ t(`sandbox.agentVoice.downloadsOnce`, { size: downloadSize(shared) }) }}
        </p>
    </div>
</template>
