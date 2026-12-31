<!-- A role from across the room: the name it is called by, and the voices it answers in. Whether a device listens at all is its
     reader's own switch (Settings ▸ Voice). -->
<script setup lang="ts">
import { type VoicePicks, VoiceSettingsSchema } from "@intentic/sandbox-contract/schemas/voice";
import { daemonBelowFloor } from "@intentic/sandbox-contract/state/daemon-floor";
import { Row, RowGroup, RowNote, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { daemonVersion } from "../../../../client/sandbox/daemon/useDaemonVersion";
import HintLanes from "../../../../components/hint/HintLanes.vue";
import { useRoles } from "../../../../models/sandbox/roles/useRoles";
import { useSandboxSettings } from "../../../../models/sandbox/useSandboxSettings";
import type { Speaking } from "../../agent-settings/behaviour/voice/voiceChoices";
import VoiceList from "../../agent-settings/behaviour/voice/VoiceList.vue";
import { keepsName, type NameTrouble, nameTrouble } from "./roleName";

const t = useT();

const { roleId, label } = defineProps<{ roleId: string; label: string }>();
const name = defineModel<string>("name", { required: true });
const voices = defineModel<VoicePicks>("voices", { required: true });

const { roles } = useRoles();
const { settings } = useSandboxSettings();

// compat(daemon<1.497.0): its roles have no name and no voice, and it drops both from a role it is sent.
const kept = computed(() => !daemonBelowFloor(daemonVersion.value, `1.497.0`));

// Written when the field is left. A name that would never be told apart stays in the field, with why, and off the role.
const typed = ref<string>();
const shown = computed(() => typed.value ?? name.value);
const trouble = computed(() => nameTrouble(shown.value, roleId, roles.value));
const refused = computed(() => !keepsName(shown.value, roleId, roles.value));
const onInput = (event: Event): void => {
    if (event.target instanceof HTMLInputElement) {
        typed.value = event.target.value;
    }
};
const commit = (): void => {
    if (typed.value !== undefined && !refused.value) {
        name.value = typed.value.trim();
        typed.value = undefined;
    }
};
const saidOf = (said: NameTrouble | undefined): string | undefined => {
    switch (said?.kind) {
        case undefined:
            return undefined;
        case `invalid`:
            return t(`sandbox.roleByVoice.invalid`);
        case `short`:
            return t(`sandbox.roleByVoice.short`);
        case `alike`:
            return t(`sandbox.roleByVoice.alike`, { name: said.name });
        case `full`:
            return t(`sandbox.roleByVoice.full`, { count: said.most });
    }
};
const wrong = computed(() => saidOf(trouble.value));

// The role's voices over the sandbox's: a language it says nothing about is spoken as the Voice settings say.
const speaking = computed((): Speaking => {
    const { voices: under, ...voice } = settings.value?.voice ?? VoiceSettingsSchema.parse({});
    return { ...voice, voices: voices.value, under };
});
</script>

<template>
    <RowGroup v-if="kept" data-setting="role-by-voice" :label="t(`sandbox.roleByVoice.group`)">
        <Row icon="microphone" :title="t(`sandbox.roleByVoice.answersTo`)">
            <template #hint>
                <HintLanes
                    :title="t(`sandbox.roleByVoice.hint.title`)"
                    :lanes="[
                        {
                            steps: [
                                { icon: `microphone`, text: t(`sandbox.roleByVoice.hint.says`, { name: shown.trim() === `` ? label : shown.trim() }) },
                                { icon: `comments`, text: t(`sandbox.roleByVoice.hint.starts`, { role: label }), tone: `good` },
                            ],
                        },
                    ]"
                />
            </template>
            <template #control>
                <input
                    type="text"
                    autocomplete="off"
                    spellcheck="false"
                    maxlength="40"
                    :placeholder="t(`sandbox.roleByVoice.noName`)"
                    :aria-label="t(`sandbox.roleByVoice.answersTo`)"
                    :aria-invalid="refused"
                    :class="ui.input({ size: `sm` }, `w-40`)"
                    :value="shown"
                    @input="onInput"
                    @change="commit"
                    @keydown.enter="commit"
                />
            </template>
        </Row>
        <RowNote v-if="wrong !== undefined" icon="exclamation-triangle" tone="warning">{{ wrong }}</RowNote>
    </RowGroup>
    <VoiceList v-if="kept" :key="roleId" data-setting="role-voices" :speaking="speaking" :disabled="settings === undefined" @pick="(picked) => (voices = picked)" />
</template>
