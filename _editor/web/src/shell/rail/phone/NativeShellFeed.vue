<!-- WHAT THE WEB'S OWN FRAME SAYS AROUND A SANDBOX, TOLD TO THE ANDROID APP (nativeShell.ts words it). The app draws no rail and
     no menu of this page's, so what only this page works out for them goes to its dock and its More as they would say it: how
     the Workspace, Run and Connections tiles stand, what the sandbox needs and the press that answers it, who is here, what is
     heard or seen of the reader's computers, their own phone's page, a first run's checklist. Said whole, again whenever a
     word of it moves. Draws nothing. -->
<script setup lang="ts">
import { page } from "@intentic/sandbox-contract/app-routes";
import { t } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, watch } from "vue";
import { type NativeSensing, type NativeStart, tellNative } from "../../../app/environments/nativeApp";
import { keepShellPresses, shellAskedAt } from "../../../app/environments/nativeShellPresses";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { presenceOf, type SandboxPresence } from "../../../client/sandbox/wake/sandboxPresence";
import { GETTING_STARTED } from "../../../features/agents/board/native/nativeCards";
import { useGettingStarted } from "../../../features/gettingStarted/useGettingStarted";
import { useSessionStop } from "../../../features/sandbox/audio/sessionStop";
import { useWatchingStop } from "../../../features/sandbox/camera/watchingStop";
import { useRebuildOffer } from "../../../features/sandbox/environment/rebuild/useRebuildOffer";
import { useSandboxAttention } from "../../../features/sandbox/overview/sandboxAttention";
import { useDiskPressure } from "../../../features/sandbox/overview/storage/useDiskPressure";
import { here } from "../../../lib/routes/links";
import { rpcPrefix } from "../../../lib/queryKeys";
import { queryClient } from "../../../lib/queryPersistence";
import { usePhoneDoors } from "../../../models/phone-rules/usePhoneRules";
import { hearingName, hearingsOf } from "../../../models/sandbox/audio/hearing";
import { useListening } from "../../../models/sandbox/audio/listeningWatch";
import { ownPreviews } from "../../../models/sandbox/camera/cameraPreview";
import { seeingName, seeingsOf } from "../../../models/sandbox/camera/seeing";
import { useWatching } from "../../../models/sandbox/camera/watchingWatch";
import { chimeAlerts } from "../../../workbench/browser-tab/tabPreferences";
import { presenceOthers } from "../../../workbench/presence/usePresence";
import { RUN_VIEW_ID } from "../../../workbench/views/registry";
import { useConnectionsBadge, useSectionTiles } from "../sectionTiles";
import { nativeNeed, nativePath, nativePerson, nativeTile } from "./nativeShell";

const { activeSandboxId, sandboxes } = useSandbox();
const { tiles } = useSectionTiles();
const connections = useConnectionsBadge();
const badgeOf = (id: string) => nativeTile(tiles.value.find((tile) => tile.id === id)?.badge);

const { needs, notes, known } = useSandboxAttention();
const rebuild = useRebuildOffer();
const disk = useDiskPressure();
const rows = computed(() => {
    const presses = {
        rebuild: rebuild.offered.value ? { busy: rebuild.busy.value, failure: rebuild.notice.value?.title } : undefined,
        clean: { busy: disk.cleaning.value, failure: disk.cleanNotice.value?.title },
    };
    return [...needs.value, ...notes.value].map((item) => nativeNeed(item, presses));
});

const heard = useListening();
const seen = useWatching();
const listening = useSessionStop();
const watching = useWatchingStop();
const hearings = computed(() => hearingsOf(heard.value));
const seeings = computed(() => seeingsOf(seen.value, ownPreviews.value));
// What a program here reads has no Stop: it ends when that program does.
const stops = computed(() => [
    ...hearings.value.flatMap((hearing) => (hearing.kind === `session` ? [{ busy: listening.stopping.value.has(hearing.session.id), stop: () => listening.stop(hearing.session.id) }] : [])),
    ...seeings.value.flatMap((seeing) => (seeing.kind === `session` ? [{ busy: watching.stopping.value.has(seeing.session.id), stop: () => watching.stop(seeing.session.id) }] : [])),
    ...ownPreviews.value.map((preview) => ({ busy: false, stop: () => preview.stop() })),
]);
const sensing = computed((): NativeSensing | undefined => {
    const names = [...hearings.value.map((hearing) => hearingName(hearing)), ...seeings.value.map((seeing) => seeingName(seeing))];
    const [only] = names;
    if (only === undefined) {
        return undefined;
    }
    const hears = hearings.value.length > 0;
    const failure = listening.failure.value ?? watching.failure.value;
    return {
        title: hears && seeings.value.length > 0 ? t(`sandbox.sensing.title`) : hears ? t(`sandbox.listening.title`) : t(`sandbox.watching.title`),
        what: names.length === 1 ? only : t(`sandbox.sensing.count`, { count: names.length }, names.length),
        ...(stops.value.length === 0 ? {} : { press: { id: `sensing`, label: t(`sandbox.listening.stop`) } }),
        ...(stops.value.some(({ busy }) => busy) ? { busy: true } : {}),
        ...(failure === undefined ? {} : { failure }),
    };
});

// The phone its reader carries for somebody who manages it here, as the account panel says it (AccountPanel.vue).
const doors = usePhoneDoors();
const phones = computed(() => {
    const carried = doors.value.filter((phone) => !phone.manages);
    return carried.length === 0 ? undefined : nativePath(here(page.phones(carried.length === 1 ? carried[0]?.phone : undefined)));
});

const tour = useGettingStarted();
const start = computed((): NativeStart | undefined => {
    const path = nativePath(here(page.boardCard(GETTING_STARTED)));
    if (tour.visible.value) {
        const { settled, total } = tour.progress.value;
        return { label: t(`gettingStarted.panel.title`), says: t(`gettingStarted.panel.progress`, { settled, total }), path };
    }
    return tour.reopenable.value ? { label: t(`gettingStarted.panel.show`), path, press: `start` } : undefined;
});

const others = computed(() => sandboxes.value.filter(({ id }) => id !== activeSandboxId.value).map((option) => ({ id: option.id, presence: presenceOf(option, undefined) })));
const inPresence = (...presences: readonly SandboxPresence[]): readonly string[] => others.value.filter(({ presence }) => presences.includes(presence)).map(({ id }) => id);

const presses = computed(
    () =>
        new Map<string, () => void>([
            [`rebuild`, () => void (rebuild.busy.value || rebuild.start())],
            [`clean`, () => void (disk.cleaning.value || disk.clean())],
            [`sensing`, () => stops.value.filter(({ busy }) => !busy).forEach(({ stop }) => stop())],
            [`start`, () => void tour.show()],
        ]),
);
watch(presses, keepShellPresses, { immediate: true });

const told = computed(() => {
    const sandbox = activeSandboxId.value;
    if (sandbox === undefined) {
        return undefined;
    }
    return {
        sandbox,
        shell: {
            workspace: badgeOf(`workspace`),
            run: badgeOf(RUN_VIEW_ID),
            connections: nativeTile(connections.value),
            // Not before they are read: the app says its own list until then.
            needs: known.value ? rows.value : undefined,
            here: presenceOthers.value.map(nativePerson),
            sensing: sensing.value,
            phones: phones.value,
            start: start.value,
            asleep: inPresence(`asleep`, `away`),
            away: inPresence(`away`),
            rings: chimeAlerts.value,
        },
    };
});
watch(
    () => JSON.stringify(told.value),
    () => {
        if (told.value !== undefined) {
            tellNative({ kind: `shell`, ...told.value });
        }
    },
    { immediate: true },
);
// No computer tells what stopped on it, and out of sight this page does not ask.
watch(shellAskedAt, () => void queryClient.invalidateQueries({ queryKey: rpcPrefix(`runs.active`) }));
onBeforeUnmount(() => keepShellPresses(new Map()));
</script>

<template>
    <slot />
</template>
