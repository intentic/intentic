<!-- WHICH VOICE SPEAKS EACH LANGUAGE, a line each: heard at its start, changed at its end. The sandbox's own voices
     (AgentVoice.vue), or a role's over them (roles/speaks/RoleByVoice.vue). The reader's languages always have a line, and
     any other has one once it is given a voice. -->
<script setup lang="ts">
import { isCloudVoiceEngine, voiceEngineOf, type VoiceId, type VoicePicks } from "@intentic/sandbox-contract/schemas/voice";
import { Button, Icon, Notice, type NoticeModel, type PickerOption, PickerPanel, ResponsiveOverlay, Row, RowGroup, RowNote, ui, useDevice } from "@intentic/ui";
import { formatPercent } from "@intentic/ui/format";
import { activeLocale, useT } from "@intentic/ui/i18n";
import { computed, nextTick, ref, shallowReactive } from "vue";
import { sandboxRpc } from "../../../../../client/sandbox/sandboxRpc";
import { useSandboxQuery } from "../../../../../client/sandbox/useSandboxQuery";
import { SPEECH_VOICES } from "../../../../../lib/queryKeys";
import { queryClient } from "../../../../../lib/queryPersistence";
import { useVoicePreview } from "./useVoicePreview";
import VoiceChoices from "./VoiceChoices.vue";
import { type LanguageVoices, listedLanguages, readersLanguages, type Speaking, unlistedLanguages, voicesFor, withVoiceFor } from "./voiceChoices";
import VoicePlay from "./VoicePlay.vue";

// What is written on it lands on the group: the panels beside it are not where a setting is found.
defineOptions({ inheritAttrs: false });

const { speaking, disabled = false } = defineProps<{ speaking: Speaking; disabled?: boolean }>();
const emit = defineEmits<{ pick: [voices: VoicePicks] }>();

const t = useT();
const { mobile } = useDevice();

const { query, loaded } = useSandboxQuery({
    queryKey: SPEECH_VOICES.of(),
    queryFn: () => sandboxRpc.speech.voices(),
});
const view = computed(() => query.data.value);
const unread = computed((): NoticeModel | undefined => {
    const read = loaded.value;
    if (read.state !== `failed`) {
        return undefined;
    }
    const { error, retry } = read;
    return {
        tone: `warning`,
        title: t(`sandbox.agentVoice.unavailable`),
        detail: error,
        ...(retry === undefined ? {} : { action: { label: t(`ui.action.tryAgain`), run: retry } }),
    };
});

// ---- the lines ----

// Languages given a line on this visit: one still spoken by its usual voice says nothing the next visit has to be told.
const added = ref<string[]>([]);
const reader = computed(() => readersLanguages(activeLocale.value, navigator.languages));
const lines = computed(() => {
    const read = view.value;
    return listedLanguages(read, speaking, { reader: reader.value, added: added.value, locale: activeLocale.value }).map((line) => ({
        ...line,
        voices: read === undefined ? undefined : voicesFor(read, speaking, line.language, activeLocale.value),
    }));
});
type Line = (typeof lines.value)[number];

// Beside the name: what tells it from its namesakes, or that nobody picked it.
const about = ({ now, usual }: LanguageVoices): string | undefined => (now?.id === usual ? t(`sandbox.agentVoice.usual`) : now?.about);
const choosable = ({ groups }: LanguageVoices): boolean => groups.flatMap((group) => group.voices).length > 1;

// ---- hearing one ----

const preview = useVoicePreview(() => void queryClient.invalidateQueries({ queryKey: SPEECH_VOICES.of() }));
// A local voice on a machine that cannot run one would only fail; a provider's voice still speaks there.
const playable = (voice: VoiceId | undefined): boolean => {
    const engine = voice === undefined ? undefined : voiceEngineOf(voice);
    return engine !== undefined && (view.value?.provisioned !== false || engine === `connected` || isCloudVoiceEngine(engine));
};
const toggle = (line: Line): void => {
    if (line.voices?.now !== undefined) {
        preview.toggle(line.language, line.voices.now.id);
    }
};
// Beside the button that was pressed. A phone's line has room for the figure alone, which the word before it cut off.
const waitOf = ({ language: of, voices }: Line): string | undefined => {
    if (preview.stageOf(of, voices?.now?.id) === `idle`) {
        return undefined;
    }
    return mobile.value && preview.percent.value !== undefined ? formatPercent(preview.percent.value, 0) : preview.wait.value;
};

// ---- choosing one ----

const triggers = shallowReactive(new Map<string, HTMLElement>());
const setTrigger = (of: string, el: unknown): void => {
    if (el instanceof HTMLElement) {
        triggers.set(of, el);
    } else {
        triggers.delete(of);
    }
};
// The language stays named once its list is put away: the panel hands the keyboard back to that line's voice.
const language = ref<string>();
const choosing = ref(false);
const chosen = computed(() => lines.value.find((line) => line.language === language.value));
const choose = (of: string): void => {
    language.value = of;
    choosing.value = true;
};
// Put away, the list takes its sample with it, unless it is the voice the line now shows, whose own button can stop it.
const close = (kept: VoiceId | undefined): void => {
    if (language.value !== undefined) {
        preview.stopUnless(language.value, kept);
    }
    choosing.value = false;
};
const open = computed({
    get: () => choosing.value && chosen.value !== undefined,
    set: (shown: boolean) => {
        if (!shown) {
            close(chosen.value?.voices?.now?.id);
        }
    },
});
const pick = (line: Line, voice: VoiceId): void => {
    if (voice !== line.voices?.now?.id) {
        // One picked back to its usual voice keeps its line while the page is open, so nothing jumps from under the press.
        added.value = [...added.value, line.language];
        emit(`pick`, withVoiceFor(speaking.voices, line.language, voice, line.voices?.usual));
    }
    close(voice);
};

// ---- another language ----

const adding = ref(false);
const add = ref<HTMLElement>();
const pickLanguage = (event: MouseEvent): void => {
    // The button itself, so the panel closing hands the keyboard back to it.
    add.value = event.currentTarget as HTMLElement;
    adding.value = !adding.value;
};
const offered = computed((): PickerOption[] => {
    const read = view.value;
    if (read === undefined || !adding.value) {
        return [];
    }
    return unlistedLanguages(read, speaking, lines.value, activeLocale.value).map(({ language: value, label }) => {
        const speaks = voicesFor(read, speaking, value, activeLocale.value).now?.name;
        return speaks === undefined ? { value, label } : { value, label, description: speaks };
    });
});
// The new line opens on its voices: a language is added to be given one.
const addLanguage = async (picked: string): Promise<void> => {
    adding.value = false;
    added.value = [...added.value, picked];
    await nextTick();
    const voices = lines.value.find((line) => line.language === picked)?.voices;
    if (voices !== undefined && choosable(voices)) {
        choose(picked);
    }
};
</script>

<template>
    <RowGroup v-bind="$attrs" :label="t(`sandbox.agentVoice.voices`)">
        <template v-if="view !== undefined" #actions>
            <Button
                size="small"
                tier="boring"
                :label="t(`sandbox.agentVoice.addLanguage`)"
                :disabled="disabled"
                aria-haspopup="listbox"
                :aria-expanded="adding"
                @click="pickLanguage"
            >
                <template #icon><Icon name="plus" /></template>
            </Button>
        </template>

        <RowNote v-if="unread !== undefined" variant="block"><Notice :of="unread" /></RowNote>
        <template v-for="line in unread === undefined ? lines : []" :key="line.language">
            <Row lead="face" one-line :data-voice-language="line.language">
                <template #lead>
                    <VoicePlay
                        :stage="preview.stageOf(line.language, line.voices?.now?.id)"
                        :percent="preview.percent.value"
                        :voice="line.label"
                        :disabled="!playable(line.voices?.now?.id)"
                        @click="toggle(line)"
                    />
                </template>
                <!-- The wait is said beside the button that was pressed, in the room between the language and its voice: neither moves. -->
                <template #title>
                    <span class="flex min-w-0 items-baseline gap-2.5">
                        <span class="shrink-0">{{ line.label }}</span>
                        <span role="status" class="min-w-0 truncate text-2xs font-normal tabular-nums text-muted">{{ waitOf(line) }}</span>
                    </span>
                </template>
                <template #control>
                    <!-- Holds the voice's place, so the line does not grow when it is read. -->
                    <span v-if="line.voices === undefined" class="skeleton block h-2.5 w-24" />
                    <component
                        :is="choosable(line.voices) ? `button` : `span`"
                        v-else
                        :ref="(el: unknown) => setTrigger(line.language, el)"
                        :type="choosable(line.voices) ? `button` : undefined"
                        :disabled="choosable(line.voices) ? disabled : undefined"
                        :class="choosable(line.voices) ? ui.value(`flex-row items-center gap-2`) : `flex min-w-0 items-center gap-2`"
                        :aria-haspopup="choosable(line.voices) ? `dialog` : undefined"
                        :aria-expanded="choosable(line.voices) ? choosing && language === line.language : undefined"
                        :aria-label="choosable(line.voices) ? t(`sandbox.agentVoice.voiceIn`, { language: line.label, voice: line.voices.now?.name ?? `` }) : undefined"
                        @click="choosable(line.voices) && choose(line.language)"
                    >
                        <span class="flex min-w-0 items-baseline gap-2">
                            <span class="truncate text-sm leading-tight text-content">{{ line.voices.now?.name }}</span>
                            <span class="min-w-0 truncate text-2xs text-subtle">{{ about(line.voices) }}</span>
                        </span>
                        <Icon v-if="choosable(line.voices)" name="chevron-down" class="shrink-0 text-2xs text-subtle" aria-hidden="true" />
                    </component>
                </template>
            </Row>
            <RowNote v-if="!(choosing && language === line.language) && preview.troubleOf(line.language) !== undefined" icon="exclamation-triangle" tone="warning">{{
                preview.troubleOf(line.language)
            }}</RowNote>
        </template>
        <RowNote v-if="view?.provisioned === false" icon="exclamation-triangle" tone="warning">{{ t(`sandbox.agentVoice.unprovisioned`) }}</RowNote>
    </RowGroup>

    <ResponsiveOverlay
        v-model="open"
        :anchor="language === undefined ? undefined : triggers.get(language)"
        :header="chosen?.label"
        side="bottom"
        cross="end"
        panel-class="w-72"
    >
        <VoiceChoices
            v-if="chosen?.voices !== undefined"
            :key="chosen.language"
            :language="chosen.language"
            :label="chosen.label"
            :voices="chosen.voices"
            :preview="preview"
            :playable="playable"
            @pick="(voice) => chosen !== undefined && pick(chosen, voice)"
        />
    </ResponsiveOverlay>
    <ResponsiveOverlay v-model="adding" :anchor="add" :header="t(`sandbox.agentVoice.addLanguage`)" side="bottom" cross="end" panel-class="w-72">
        <PickerPanel
            :options="offered"
            :selected-value="undefined"
            :list-label="t(`sandbox.agentVoice.addLanguage`)"
            :autofocus="!mobile"
            @pick="addLanguage($event.value)"
            @close="adding = false"
        />
    </ResponsiveOverlay>
</template>
