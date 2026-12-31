<!-- WHERE THE ASSISTANT STANDS on Intentic OS: its page is laid over this by the app (../usePageStage.ts), and until it is there,
     or where it cannot be, this says why and has the one press that helps. -->
<script setup lang="ts">
import { Button, Icon, Meter } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, ref, useTemplateRef, watch } from "vue";
import type { LocalBrowserRoster } from "../../../app/environments/localHost";
import NoSandboxes from "../newTab/NoSandboxes.vue";
import { sandboxPath, SIGN_IN_PATH } from "../sandboxPaths";
import { hasRoom, roomFace } from "./deskRoom";
import type { RoomFrame } from "./roomFrame";
import { useDeskHere } from "./useDesk";

const { roster, over = false } = defineProps<{
    roster: LocalBrowserRoster | undefined;
    /** Over what is in front, and not on the desktop. */
    over?: boolean;
}>();

const t = useT();
const desk = useDeskHere();
const face = computed(() => roomFace(roster, desk?.room.value));

const area = useTemplateRef<HTMLElement>(`area`);
let own: RoomFrame | undefined;
const hold = (frame: RoomFrame | undefined): void => {
    // The other of the two may have it by now.
    if (desk !== undefined && (frame !== undefined || desk.frame.value === own)) {
        desk.frame.value = frame;
    }
    own = frame;
};
watch(
    () => (hasRoom(face.value) ? area.value : null),
    (element) => hold(element === null ? undefined : { element, over }),
    { flush: `post`, immediate: true },
);
onBeforeUnmount(() => hold(undefined));

// Said once the wait is one: most times it is there before anybody looks.
const LATE_MS = 700;
const isLate = ref(false);
watch(
    () => face.value.is === `coming`,
    (waits, _before, onCleanup) => {
        isLate.value = false;
        if (waits) {
            const late = setTimeout(() => (isLate.value = true), LATE_MS);
            onCleanup(() => clearTimeout(late));
        }
    },
    { immediate: true },
);
</script>

<template>
    <div ref="area" class="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center" :data-desk-room="face.is">
        <template v-if="face.is === `signedOut`">
            <p class="text-sm font-medium text-content">{{ t(`local.browser.desk.signIn`) }}</p>
            <Button size="small" tier="accent" :label="t(`local.browser.you.signIn`)" @click="desk?.go(SIGN_IN_PATH)" />
        </template>
        <NoSandboxes v-else-if="face.is === `none`" signed-in @go="(path) => desk?.go(path)" />
        <template v-else-if="face.is === `making`">
            <p class="text-sm font-medium text-content">{{ t(`local.browser.desk.making`) }}</p>
            <Meter size="md" class="w-56 max-w-full" :value="face.share" :label="t(`local.browser.desk.making`)" />
        </template>
        <template v-else-if="face.is === `makingFailed`">
            <p class="text-sm font-medium text-content">{{ t(`local.browser.newTab.makingFailed`) }}</p>
            <p class="max-w-md text-xs text-muted">{{ face.why }}</p>
            <Button size="small" tier="accent" :label="t(`ui.action.tryAgain`)" @click="desk?.go(sandboxPath(face.box.id))" />
        </template>
        <template v-else-if="face.is === `failed`">
            <p class="text-sm font-medium text-content">{{ t(`local.browser.desk.unreachable`) }}</p>
            <Button size="small" tier="accent" :label="t(`ui.action.tryAgain`)" @click="desk?.does(`again`)" />
        </template>
        <Icon v-else-if="face.is === `coming` && isLate" name="spinner" spin class="text-lg text-subtle" aria-hidden="true" />
    </div>
</template>
