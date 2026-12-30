<script setup lang="ts">
import { Button, Icon, Row, RowGroup, ToggleSwitch, ui } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { formatList } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useTier } from "../../client/sandbox/useTier";
import { useWakeListener } from "../../models/voice/useWakeListener";
import { useWakeNames } from "../../models/voice/wakeNames";
import { wakeStatus } from "../../models/voice/wakeStatus";
import { here, page } from "../../lib/routes/links";
import DictationRow from "./DictationRow.vue";
import ListenHint from "./hints/ListenHint.vue";
import SettingsVoiceMic from "./SettingsVoiceMic.vue";

// Talking to the agent, on this device, as one list: when dictated words go (DictationRow.vue), and talking from across the
// room: whether this device listens for the roles' names (its own microphone, so its own switch, kept in this browser) and
// where listening stands. The names are the roles' (schemas/roles.ts `wakeWord`), the same on every device, so they are
// chosen there (Sandbox ▸ Roles, RoleByVoice.vue) and only listed here. The listening is chat/wake's; this only switches it.

const t = useT();

const listener = useWakeListener();
const { canShip } = useTier();
const now = useNow(
    computed(() => listener.pausedUntil.value !== undefined),
    30_000,
);

const { names } = useWakeNames();
const called = computed(() => names.value?.[0]);
const paused = computed(() => listener.pausedUntil.value !== undefined && listener.pausedUntil.value > now.value);
const listening = computed(
    () => listener.enabled.value && !paused.value && (listener.phase.value === `listening` || listener.phase.value === `elsewhere`),
);
// Where it stands, as the status bar's chip says it; while it simply listens, without what the rows below say, the names
// and the microphone.
const status = computed(() => {
    const said = wakeStatus(listener, now.value);
    return said === undefined || !listening.value || said.tone === `readying` || said.tone === `warning`
        ? said
        : { icon: said.icon, label: t(`chat.wake.line.listening`), detail: listener.deafTo.value === undefined ? undefined : said.detail };
});

// Where a name is chosen: on its role, which only a maintainer edits.
const nameSettings = computed(() => here(page.sandboxSettings(`roles`, { query: { open: called.value?.role?.id } })));
const listed = computed(() => (names.value === undefined || names.value.length === 0 ? t(`settings.settingsVoice.noNames`) : formatList(names.value.map(({ word }) => word))));
</script>

<template>
    <RowGroup :label="t(`settings.section.voice`)">
        <!-- Dictation keeps an anchor of its own (settingsNav.ts `within`), so its name still leads to it. -->
        <DictationRow id="dictation" class="scroll-mt-4" />
        <Row data-setting="wake-word" icon="waveform" :title="t(`settings.settingsVoice.listen`)">
            <template v-if="called !== undefined" #hint><ListenHint :word="called.word" :role="called.role?.label ?? called.role?.id" /></template>
            <template #control>
                <ToggleSwitch
                    :model-value="listener.enabled.value"
                    :aria-label="t(`settings.settingsVoice.listen`)"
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
        <Row icon="users" :title="t(`settings.settingsVoice.names`)">
            <template #control>
                <!-- The names are their own way to where they are chosen, for a reader who may choose them. -->
                <RouterLink
                    v-if="canShip"
                    :to="nameSettings"
                    :class="ui.value(`-mx-0 -me-2 flex-row items-center gap-1.5 text-sm font-medium text-content`)"
                >
                    {{ listed }}<Icon name="chevron-right" class="text-2xs text-subtle" aria-hidden="true" />
                    <span class="sr-only">{{ t(`settings.settingsVoice.namesChange`) }}</span>
                </RouterLink>
                <span v-else class="text-sm font-medium text-content">{{ listed }}</span>
            </template>
        </Row>
        <SettingsVoiceMic />
    </RowGroup>
</template>
