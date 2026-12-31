<!-- WHICH VOICE SPEAKS A LANGUAGE, picked and heard in one row: the sandbox's own voices (AgentVoice.vue), or a role's over
     them (roles/speaks/RoleByVoice.vue). One language at a time: the picker shows what speaks it now, and the list under it
     every language given a voice of its own. -->
<script setup lang="ts">
import { isCloudVoiceEngine, voiceEngineOf, type VoicePicks } from "@intentic/sandbox-contract/schemas/voice";
import { Icon, Notice, type NoticeModel, Row, RowNote, ui } from "@intentic/ui";
import { activeLocale, useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { sandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import { useSandboxQuery } from "../../../../client/sandbox/useSandboxQuery";
import { SPEECH_VOICES } from "../../../../lib/queryKeys";
import { queryClient } from "../../../../lib/queryPersistence";
import { useSpeechPlayer } from "../../../../models/voice/speechPlayer";
import { defaultVoiceFor, initialLanguage, languageChoices, pickedVoices, sampleSentence, type Speaking, voiceChoices, withVoiceFor } from "./agentVoice";

const t = useT();

const { speaking, disabled = false } = defineProps<{ speaking: Speaking; disabled?: boolean }>();
const emit = defineEmits<{ pick: [voices: VoicePicks] }>();

const { query: voicesRead, error: voicesError } = useSandboxQuery({
    queryKey: SPEECH_VOICES.of(),
    queryFn: () => sandboxRpc.speech.voices(),
});
const view = computed(() => voicesRead.data.value);
const refreshVoices = (): void => void queryClient.invalidateQueries({ queryKey: SPEECH_VOICES.of() });

const selectValue = (event: Event): string | undefined => (event.target instanceof HTMLSelectElement ? event.target.value : undefined);

const languages = computed(() => (view.value === undefined ? [] : languageChoices(view.value, speaking, activeLocale.value)));
// The language being looked at is the row's own state, not a setting: it opens on the reader's language and stays
// where it was put, unless what it was put on stops being spoken (its provider went).
const chosenLanguage = ref<string>();
const language = computed(() => {
    const chosen = chosenLanguage.value;
    return chosen !== undefined && languages.value.some((choice) => choice.value === chosen)
        ? chosen
        : initialLanguage(languages.value, activeLocale.value);
});
const setLanguage = (event: Event): void => {
    chosenLanguage.value = selectValue(event);
};

const voices = computed(() => (view.value === undefined ? [] : voiceChoices(view.value, speaking, language.value)));
const picked = computed(() => speaking.voices[language.value] ?? ``);
const setVoice = (event: Event): void => {
    const chosen = selectValue(event);
    if (chosen !== undefined) {
        emit(`pick`, withVoiceFor(speaking.voices, language.value, chosen));
    }
};

const picks = computed(() => pickedVoices(speaking, view.value, activeLocale.value));

// ---- hearing it ----

// The page's one player, so a preview stops a reply being read and the other way round. Plays what the select shows:
// the pick, or what speaks the language without one.
const player = useSpeechPlayer();
const previewVoice = computed(() =>
    picked.value !== `` ? picked.value : view.value === undefined ? undefined : defaultVoiceFor(view.value, speaking, language.value),
);
const previewKey = computed(() => (previewVoice.value === undefined ? undefined : `preview:${previewVoice.value}`));
const previewing = computed(() => previewKey.value !== undefined && player.speaking.value === previewKey.value);
const previewWaiting = computed(() => previewing.value && player.state.value !== `speaking`);
// A local voice on a machine that cannot run one would only fail; a provider's voice still speaks there.
const canPreview = computed(() => {
    const id = previewVoice.value;
    const engine = id === undefined ? undefined : voiceEngineOf(id);
    return engine !== undefined && (view.value?.provisioned !== false || engine === `connected` || isCloudVoiceEngine(engine));
});
const previewLabel = computed(() => (previewing.value ? t(`sandbox.agentVoice.stop`) : t(`sandbox.agentVoice.play`)));
// Progress belongs under the controls: the longer preparing/downloading words must not wrap the compact Play/Stop press
// onto a line of its own and move the pickers while a preview starts.
const previewStatus = computed(() => {
    if (!previewing.value) {
        return undefined;
    }
    if (player.state.value === `downloading`) {
        return t(`sandbox.agentVoice.downloading`, { percent: Math.round((player.progress.value ?? 0) * 100) });
    }
    return previewWaiting.value ? t(`sandbox.agentVoice.preparing`) : undefined;
});
// The player's last word stays on screen only once this row has asked it for something.
const previewed = ref(false);
const previewNotice = computed(() => (previewed.value ? player.notice.value : undefined));

const togglePreview = (): void => {
    if (previewing.value) {
        player.stop();
        return;
    }
    const id = previewVoice.value;
    const key = previewKey.value;
    if (id === undefined || key === undefined) {
        return;
    }
    previewed.value = true;
    // A first preview of a voice may have downloaded its model, which the list then stops offering as a download.
    void player.say(sampleSentence(language.value), { key, voice: id, as: `plain`, lang: language.value }).then(refreshVoices);
};

const voicesFailure = computed<NoticeModel | undefined>(() =>
    voicesError.value === undefined ? undefined : { tone: `warning`, title: t(`sandbox.agentVoice.unavailable`), detail: voicesError.value },
);
</script>

<template>
    <Row v-if="view !== undefined" icon="globe" :title="t(`sandbox.agentVoice.voiceFor`)" wide-control indent>
        <template #control>
            <div class="flex flex-wrap items-center gap-2">
                <select class="ui-field-box ui-field-sm w-36" :aria-label="t(`sandbox.agentVoice.language`)" :value="language" @change="setLanguage">
                    <option v-for="choice in languages" :key="choice.value" :value="choice.value">{{ choice.label }}</option>
                </select>
                <select class="ui-field-box ui-field-sm w-60" :aria-label="t(`sandbox.agentVoice.voice`)" :value="picked" :disabled="disabled" @change="setVoice">
                    <option v-for="choice in voices" :key="choice.value" :value="choice.value">{{ choice.label }}</option>
                </select>
                <button
                    type="button"
                    :class="ui.textButton({ tone: `quiet` }, `font-medium tabular-nums`)"
                    :disabled="!canPreview"
                    :aria-pressed="previewing"
                    @click="togglePreview"
                >
                    <Icon :name="previewWaiting ? `spinner` : previewing ? `stop` : `play`" :spin="previewWaiting" />{{ previewLabel }}
                </button>
            </div>
        </template>
        <template v-if="previewStatus !== undefined || picks.length > 0" #below>
            <div class="flex flex-col gap-1">
                <p v-if="previewStatus !== undefined" class="text-xs text-muted" role="status">{{ previewStatus }}</p>
                <ul v-if="picks.length > 0" class="flex flex-col gap-0.5" :aria-label="t(`sandbox.agentVoice.picked`)">
                    <li v-for="pick in picks" :key="pick.language" class="flex min-w-0 items-center gap-1.5 text-xs text-muted">
                        <span class="min-w-0 truncate">{{
                            t(`sandbox.agentVoice.override`, { language: pick.languageLabel, voice: pick.voiceLabel })
                        }}</span>
                        <button
                            type="button"
                            :class="ui.iconButton({ size: `xs`, tone: `danger` })"
                            :aria-label="t(`sandbox.agentVoice.removeOverride`, { language: pick.languageLabel })"
                            v-tooltip.top="t(`ui.action.remove`)"
                            :disabled="disabled"
                            @click="emit(`pick`, withVoiceFor(speaking.voices, pick.language, ``))"
                        >
                            <Icon name="times" class="text-2xs" />
                        </button>
                    </li>
                </ul>
            </div>
        </template>
    </Row>
    <RowNote v-if="previewNotice !== undefined" icon="exclamation-triangle" tone="warning">{{ previewNotice }}</RowNote>
    <RowNote v-if="voicesFailure !== undefined" variant="block"><Notice :of="voicesFailure" /></RowNote>
</template>
