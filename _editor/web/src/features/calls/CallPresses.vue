<!-- What a person can do in their call: be heard, be seen, show their screen, bring somebody in, hang up. -->
<script setup lang="ts">
import { Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, useTemplateRef } from "vue";
import { canShareScreen } from "../../models/calls/ownMedia";
import { type CurrentCall, toggleCamera, toggleScreen, toggleVoice } from "../../models/calls/useCalls";
import CallDevices from "./CallDevices.vue";
import CallInvite from "./CallInvite.vue";

const { call } = defineProps<{ call: CurrentCall }>();
const t = useT();

const media = computed(() => call.media);
const muted = computed(() => media.value.muted.value || media.value.unheard.value);
const seen = computed(() => media.value.camera.value !== undefined);
const sharing = computed(() => media.value.screen.value !== undefined);
// Only who started it has its sandbox ring more of its contacts.
const hosts = computed(() => call.session.call.value?.host === true && !call.session.detached.value);

const inviting = defineModel<boolean>("inviting", { default: false });
const picking = defineModel<boolean>("picking", { default: false });
const inviteAnchor = useTemplateRef<HTMLElement>(`inviteAnchor`);
const devicesAnchor = useTemplateRef<HTMLElement>(`devicesAnchor`);

// What is on wears the accent; a microphone that is off is the one thing here somebody has to notice, so it is turned over.
const press = (solid: `accent` | `ink` | `soft` = `soft`): string => ui.iconButton({ size: `xl`, round: true, solid });
</script>

<template>
    <div class="flex items-center justify-center gap-2.5" role="toolbar" :aria-label="t(`calls.going`)">
        <button
            type="button"
            :class="press(muted ? `ink` : `soft`)"
            :aria-label="muted ? t(`calls.unmute`) : t(`calls.mute`)"
            :aria-pressed="muted"
            v-tooltip.top="muted ? t(`calls.unmute`) : t(`calls.mute`)"
            data-call-mute
            @click="toggleVoice()"
        >
            <Icon :name="muted ? `microphone-off` : `microphone`" class="text-base" />
        </button>
        <button
            type="button"
            :class="press(seen ? `accent` : `soft`)"
            :aria-label="seen ? t(`calls.cameraOff`) : t(`calls.cameraOn`)"
            :aria-pressed="seen"
            v-tooltip.top="seen ? t(`calls.cameraOff`) : t(`calls.cameraOn`)"
            data-call-camera
            @click="toggleCamera()"
        >
            <Icon :name="seen ? `video` : `video-off`" class="text-base" />
        </button>
        <button
            v-if="canShareScreen()"
            type="button"
            :class="press(sharing ? `accent` : `soft`)"
            :aria-label="sharing ? t(`calls.unshare`) : t(`calls.share`)"
            :aria-pressed="sharing"
            v-tooltip.top="sharing ? t(`calls.unshare`) : t(`calls.share`)"
            data-call-screen
            @click="toggleScreen()"
        >
            <Icon name="screen" class="text-base" />
        </button>
        <button
            v-if="hosts"
            ref="inviteAnchor"
            type="button"
            :class="press()"
            :aria-label="t(`calls.add`)"
            :aria-expanded="inviting"
            v-tooltip.top="t(`calls.add`)"
            data-call-add
            @click="inviting = !inviting"
        >
            <Icon name="user-plus" class="text-base" />
        </button>
        <button
            ref="devicesAnchor"
            type="button"
            :class="press()"
            :aria-label="t(`calls.devices`)"
            :aria-expanded="picking"
            v-tooltip.top="t(`calls.devices`)"
            data-call-devices
            @click="picking = !picking"
        >
            <Icon name="sliders-h" class="text-base" />
        </button>
        <button
            type="button"
            :class="ui.iconButton({ size: `xl`, round: true, solid: `danger` })"
            :aria-label="t(`calls.hangUp`)"
            v-tooltip.top="t(`calls.hangUp`)"
            data-call-hang-up
            @click="call.session.hangUp()"
        >
            <Icon name="phone-down" class="text-lg" />
        </button>
        <CallInvite v-if="hosts" v-model="inviting" :anchor="inviteAnchor ?? undefined" :call="call" />
        <CallDevices v-model="picking" :anchor="devicesAnchor ?? undefined" :call="call" />
    </div>
</template>
