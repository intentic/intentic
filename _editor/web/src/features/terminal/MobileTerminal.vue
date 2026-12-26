<script setup lang="ts">
import { useDevice } from "@intentic/ui";
import { computed, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useOwnBar } from "../../app/environments/nativeBar";
import { useTerminalsQuery } from "../../models/terminal/terminalsQuery";
import { globalTerminalSource, useTerminalPanel } from "../../models/terminal/useTerminalPanel";
import TerminalPanel from "./TerminalPanel.vue";
import AccessGate from "../../components/access/AccessGate.vue";
import { useHeldTerminal } from "../../components/heldPlace";
import { t } from "@intentic/ui/i18n";
import { onPhone } from "./touch/onPhone";

// The mobile terminal: the same sandbox-global tmux sessions the desktop panel docks below every view, as a full-screen
// route. It opens on the terminal it was asked for, on this page or from another (useTerminalPanel.ts), and otherwise on
// one an agent waits at: `?help=` names the ask, as the Android app's card opens it.

const route = useRoute();
const router = useRouter();
const { keyboardInset } = useDevice();
// A terminal is a maintainer's: anyone below meets the gate here, never a socket that reconnects into a refusal.
const { open, refused } = useHeldTerminal();
const phone = computed(onPhone);
// The bar holds the way back and the terminals on one line; the app's own above it would take three more of its rows.
useOwnBar(() => open.value && phone.value);

const { requested, surfaced, openFocused } = useTerminalPanel();
const { sessions } = useTerminalsQuery();
const waiting = computed(() => {
    const named = route.query[`help`];
    return sessions.value.find((session) => session.help !== undefined && (named === undefined || session.help.requestId === named))?.name;
});
// Once for each way in: on the first list for any ask, and as soon as it is listed for one named. An ask that comes in
// later marks the bar (RunningNow.vue) and leaves the reader in the terminal they are typing in.
let looked: unknown;
watch(
    [() => route.query[`help`], waiting, () => sessions.value.length > 0],
    ([named, name, listed]) => {
        const way = named ?? `any`;
        if (!listed || looked === way) {
            return;
        }
        if (named === undefined || name !== undefined) {
            looked = way;
        }
        if (name !== undefined && (named !== undefined || requested.value === undefined)) {
            openFocused(name);
        }
    },
    { immediate: true },
);
</script>

<template>
    <div class="flex h-full flex-col" :style="{ paddingBottom: `${keyboardInset}px` }">
        <!-- A phone keeps the page when its last terminal closes, with a new one a press away: going back from under the
             reader hid the Undo's own terminal, and at the page's first entry had nowhere to go. -->
        <TerminalPanel
            v-if="open"
            :resizable="false"
            :poppable="false"
            :source="globalTerminalSource"
            storage-key="sandbox"
            :initial="requested"
            :surfaced="surfaced"
            @close="phone ? undefined : router.back()"
        />
        <AccessGate v-else-if="refused" :reason="refused" :place="t(`shared.terminal`)" />
    </div>
</template>
