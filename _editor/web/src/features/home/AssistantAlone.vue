<!-- THE ASSISTANT WITH NOTHING AROUND IT, as Intentic OS has it on its desktop and over whatever is in front (2026-12-31, the
     app's browser/room.rs): Home's chat on the picture that the strip's own page draws the rest of (local/browser/desk/), with
     this PC's apps under it. So this page draws its own part of that picture, and the two are one.
     It is with the one picked under the text area on this PC (room/AssistantWhose.vue), else with the one the person's assistant
     lives in wherever they sign in (models/home/assistantSandbox.ts), else with the sandbox this PC came with. -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, shallowRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { announceRoom, nameIn, onRoom, type RoomStands } from "../../app/environments/presence/assistantRoom";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { routeSandbox } from "../../lib/routes/links";
import { assistantTabPath } from "../../lib/routes/windowPaths";
import { focusComposer } from "../../models/conversations/tabs/useChat-tabs";
import { assistantSandbox } from "../../models/home/assistantSandbox";
import { desktopAssistant } from "../../models/home/desktopAssistant";
import { homeConversation } from "../../models/home/homeChat";
import { switchableSandboxes } from "../../models/sandbox/live/roster";
import DuskLight from "../../skins/DuskLight.vue";
import { duskWorn } from "../../skins/lastLight";
import { useSkin } from "../../skins/useSkin";
import { useWallpaper } from "../../skins/useWallpaper";
import MasterHomeView from "./MasterHomeView.vue";
import { ROOM_PLATES } from "./room/roomPlates";

const route = useRoute();
const router = useRouter();
const sandbox = useSandbox();
const { skin } = useSkin();
const { wallpaper } = useWallpaper();
// The picture at rest, lit where the box and its cards leave the horizon open (skins/DuskLight.vue). The strip beside this
// page draws the same picture at rest while this one is on it.
const sun = computed(() => duskWorn(skin.value, wallpaper.value));

/* WHOSE IT IS. The app always opens the one this PC came with. */
const listed = computed(() => switchableSandboxes(sandbox.sandboxes.value));
const elsewhere = computed(() => {
    const picked = desktopAssistant.value ?? assistantSandbox.value?.id;
    return picked === undefined || picked === routeSandbox(route) ? undefined : picked;
});
const goesTo = computed(() => (listed.value.some(({ id }) => id === elsewhere.value) ? elsewhere.value : undefined));
watch(goesTo, (id) => id !== undefined && void router.replace(assistantTabPath(id)), { immediate: true });
// Nothing of the one it opened on is to be seen on the way to the picked one.
const isOnItsWay = computed(() => elsewhere.value !== undefined && (goesTo.value !== undefined || listed.value.length === 0));

/* WHERE IT STANDS, and what is said to it. */
const stands = shallowRef<RoomStands>();
const picture = computed(() => {
    const on = stands.value;
    return on === undefined
        ? { inset: 0 }
        : { left: `${-on.x}px`, top: `${-on.y}px`, width: `${on.width}px`, height: `${on.height}px` };
});
const draft = computed(() => homeConversation.value?.draft);
let stop = (): void => {};
// What is written may be the name of an app, which lights up under it.
watch(
    () => nameIn(draft.value?.value ?? ``),
    (text) => announceRoom({ is: `typed`, text }),
);

/* WHEN IT IS THERE: with the text area, or with what keeps that away once that is a wait. */
const WAITS_MS = 1200;
let late: ReturnType<typeof setTimeout> | undefined;
const isHere = shallowRef(false);
watch(isHere, () => announceRoom({ is: `here` }));
watch(homeConversation, (open) => (isHere.value ||= open !== undefined));
onMounted(() => {
    stop = onRoom((told) => {
        if (told.is === `stands`) {
            stands.value = told;
        } else if (told.is === `keys`) {
            focusComposer();
        } else if (draft.value !== undefined) {
            draft.value.value = ``;
        }
    });
    isHere.value ||= homeConversation.value !== undefined;
    late = setTimeout(() => (isHere.value = true), WAITS_MS);
});
onBeforeUnmount(() => {
    clearTimeout(late);
    stop();
});

/* THE KEYS NOTHING HERE HAS A USE FOR. */
const isAtEnd = (field: HTMLTextAreaElement): boolean => field.selectionStart === field.value.length && !field.value.includes(`\n`);
const onKey = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
        return;
    }
    if (event.key === `Escape`) {
        announceRoom({ is: `away` });
    } else if (event.key === `ArrowDown` && event.target instanceof HTMLTextAreaElement && isAtEnd(event.target)) {
        event.preventDefault();
        announceRoom({ is: `down` });
    }
};
</script>

<template>
    <div class="assistant-alone relative h-full min-h-0 overflow-hidden" data-assistant-alone @keydown="onKey">
        <div class="os-desktop os-desktop-part absolute" :style="picture" aria-hidden="true">
            <DuskLight v-if="sun" :plates="ROOM_PLATES" :remember="false" part within=".assistant-alone" />
        </div>
        <MasterHomeView v-if="!isOnItsWay" class="relative" />
    </div>
</template>
