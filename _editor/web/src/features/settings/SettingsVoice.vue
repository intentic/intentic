<script setup lang="ts">
import { Button, Icon, Row, RowGroup, RowNote, ToggleSwitch } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useTier } from "../../client/sandbox/useTier";
import { useWakeListener } from "../../models/voice/useWakeListener";
import { wakeStatus } from "../../models/voice/wakeStatus";
import { here, page } from "../../lib/routes/links";
import DictationRow from "./DictationRow.vue";
import ListenHint from "./hints/ListenHint.vue";
import SettingsVoiceMic from "./SettingsVoiceMic.vue";

// Talking to the agent, on this device, as one list: when dictated words go (DictationRow.vue), and talking from across the
// room: whether this device listens for the wake word (its own
// microphone, so its own switch, kept in this browser) and where listening stands. The word itself is the sandbox's
// (SandboxSettings.voice.wake), the same on every device, so it is chosen beside the sandbox's other voice settings
// (Sandbox ▸ Agent ▸ Tools, AgentVoice.vue) and only named here. The listening is chat/wake's; this only switches it.

const t = useT();

const listener = useWakeListener();
const { canShip } = useTier();
const now = useNow(
    computed(() => listener.pausedUntil.value !== undefined),
    30_000,
);

const word = computed(() => listener.word.value);
const status = computed(() => wakeStatus(listener, now.value));

const paused = computed(() => listener.pausedUntil.value !== undefined && listener.pausedUntil.value > now.value);
const listening = computed(
    () => listener.enabled.value && !paused.value && (listener.phase.value === `listening` || listener.phase.value === `elsewhere`),
);

// Where the word is chosen: the sandbox's own Agent settings, which only a maintainer reaches.
const wordSettings = computed(() => here(page.sandboxSettings(`agent`, { query: { section: `tools` }, hash: `setting-agent-voice` })));
</script>

<template>
    <RowGroup :label="t(`settings.section.voice`)">
        <!-- Dictation keeps an anchor of its own (settingsNav.ts `within`), so its name still leads to it. -->
        <DictationRow id="dictation" class="scroll-mt-4" />
        <Row data-setting="wake-word" icon="waveform" :title="t(`settings.settingsVoice.listen`, { word })">
            <template #hint><ListenHint :word /></template>
            <template #control>
                <ToggleSwitch
                    :model-value="listener.enabled.value"
                    :aria-label="t(`settings.settingsVoice.listen`, { word })"
                    @update:model-value="(value: boolean) => listener.setEnabled(value)"
                />
            </template>
        </Row>
        <Row v-if="status !== undefined" :icon="status.icon" :title="status.label" :description="status.detail" indent>
            <template #control>
                <Button v-if="listening" size="small" thumb tier="quiet" @click="listener.pause(60)">{{
                    t(`settings.settingsVoice.pause`)
                }}</Button>
                <Button v-else-if="paused" size="small" thumb tier="quiet" @click="listener.resume()">{{
                    t(`settings.settingsVoice.resume`)
                }}</Button>
            </template>
        </Row>
        <Row icon="comments" :title="t(`settings.settingsVoice.word`)">
            <template #control>
                <!-- The word is its own way to where it is chosen, for a reader who may choose it. -->
                <RouterLink
                    v-if="canShip"
                    :to="wordSettings"
                    class="-me-2 inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-sm font-medium text-content transition-colors hover:bg-content/5"
                >
                    {{ word }}<Icon name="chevron-right" class="text-2xs text-subtle" aria-hidden="true" />
                    <span class="sr-only">{{ t(`settings.settingsVoice.wordChange`) }}</span>
                </RouterLink>
                <span v-else class="text-sm font-medium text-content">{{ word }}</span>
            </template>
        </Row>
        <RowNote v-if="!canShip" icon="info-circle">{{ t(`settings.settingsVoice.wordMaintainer`) }}</RowNote>
        <SettingsVoiceMic />
    </RowGroup>
</template>
