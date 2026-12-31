<script setup lang="ts">
import { parseHostConnection } from "@intentic/sandbox-contract/schemas/hosts";
import { isOpenNeed } from "@intentic/sandbox-contract/schemas/needs";
import { Button } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, watch } from "vue";
import { useAccess } from "../../../../client/sandbox/access/useAccess";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import { useNeeds } from "../../../../models/needs/useNeeds";
import ChatDockDismiss from "../../dock/ChatDockDismiss.vue";
import ChatDockLine from "../../dock/ChatDockLine.vue";
import { placeByHand, placeConversation } from "../pane/composerControls";
import { useFleetAdvice } from "./fleetAdvice";
import { autoPlacement, draftFleet, offeredMachine, stripView } from "./fleetPlacement";
import { hostTip, movedLine, noRoomForThisLine, offersReclaim, statusLine, staysLine, suggestLine } from "./fleetWords";
import { useFreeMemory } from "./freeMemory";
import { useRunnerUpdate } from "./runnerUpdate";

// One line of a new chat's dock while this machine is busy and one of the owner's runners has room, or memory a
// press could free (settings `offload.sessions`). Whether it shows is the machines' one read every draft shares
// (fleetAdvice.ts), so every draft open at once says the same of this machine; what this draft can do about it is its
// own. `suggest` offers the machine and leaves the press to the person; `auto` has already placed the draft there and
// says so, with the press that keeps it here; a draft that cannot start there is told why, and so is one already put
// there, with the press that updates a runner too old for it. Either way it is gone once
// the chat's first message is sent, since that is when its machine is decided for good. While the computer under this
// sandbox is what is short of memory the line names it in figures its owner can check (fleetWords.ts), and the owner
// can free some right here.

const t = useT();

const { conversation } = defineProps<{ conversation: Conversation }>();
// The draft moved to another machine from here, for the pane to light the button that now names it (ComposerSettingsButton).
const emit = defineEmits<{ placed: [] }>();

const { advice, fleet, refresh } = useFleetAdvice(() => conversation);
const draft = computed(() => draftFleet(conversation));
const runner = computed(() => conversation.runner.value);

// `auto`: follows the advice for a draft nobody placed by hand (fleetAdvice.ts autoPlacement says when).
watch(
    [advice, runner],
    () => {
        const next = autoPlacement(advice.value, { ...draft.value, runner: runner.value });
        if (next === undefined || !placeConversation(conversation, { runner: next.runner })) {
            return;
        }
        draft.value.by = next.runner === undefined ? undefined : `fleet`;
        emit(`placed`);
    },
    { immediate: true },
);

const offered = computed(() => offeredMachine(advice.value, draft.value.offered));
watch(offered, (machine) => {
    if (machine !== undefined) {
        draft.value.offered = machine.runner;
    }
});

const nameOf = (id: string): string => advice.value?.machines.find((machine) => machine.runner === id)?.name ?? id;

// "Free memory": the owner's alone (the route's floor), and only while the computer under this sandbox is what is short and
// a press would free some. Kept while a press is under way, whatever a read meanwhile says, and gone once one came to nothing.
const access = useAccess();
const freeing = useFreeMemory(refresh);
const freeingNow = computed(() => freeing.state.value.kind === `running`);
const offerFree = computed(() => {
    const last = freeing.state.value;
    if (last.kind === `running`) {
        return true;
    }
    return advice.value !== undefined && offersReclaim(advice.value) && access.can(`system.reclaimMemory`) && !(last.kind === `done` && !last.again);
});
// The press under way or what it came to, in the advice's place until waved away or pressed again.
const freeText = computed(() => {
    const last = freeing.state.value;
    if (last.kind === `running`) {
        return t(`chat.fleetAdvice.freeingMemory`);
    }
    return last.kind === `idle` ? undefined : last.text;
});

// What the line says (fleetPlacement.ts stripView), in words.
const view = computed(() => {
    const now = advice.value;
    const shown = stripView({
        advice: now,
        fleet: fleet.value,
        draft: { ...draft.value, runner: runner.value },
        offered: offered.value,
        reclaim: offerFree.value,
    });
    if (now === undefined || shown === undefined) {
        return undefined;
    }
    if (shown.kind === `stays`) {
        return { kind: shown.kind, elsewhere: shown.elsewhere, text: staysLine(shown.elsewhere) };
    }
    if (shown.kind === `moved`) {
        return { kind: shown.kind, text: movedLine(now.here, nameOf(shown.runner)) };
    }
    if (shown.kind === `offer`) {
        return { kind: shown.kind, machine: shown.machine, text: suggestLine(now.here) };
    }
    // Another machine has room but not for this draft: one short line says what keeps the draft here.
    const { elsewhere } = shown;
    return elsewhere === undefined
        ? { kind: shown.kind, text: statusLine(now.here) }
        : { kind: shown.kind, elsewhere, text: noRoomForThisLine(elsewhere) };
});

// The runner with room that only an update keeps this draft off, and its update: once pressed, the strip says it goes on
// until the runner is back (when its offer takes the strip's place), or how it ended where the runner is as old as before.
const update = useRunnerUpdate();
const outdated = computed(() => (view.value?.elsewhere?.unfit === `outdated` ? view.value.elsewhere : undefined));
const updating = computed(() => {
    const run = update.last.value;
    return run?.kind === `running` && (view.value === undefined || outdated.value?.runner === run.runner) ? run : undefined;
});
const updateText = computed(() => {
    const run = update.last.value;
    return run?.kind === `ended` && outdated.value?.runner === run.runner ? run.text : undefined;
});
// Never under agents running there: it restarts their machine.
const offerUpdate = computed(() => outdated.value !== undefined && outdated.value.agents === 0 && update.offers(outdated.value.runner));

const start = (to: string): void => {
    if (placeByHand(conversation, { runner: to })) {
        emit(`placed`);
    }
};

// The hover with every figure behind the line, naming the card that proposes a smaller WSL VM while one waits for this
// computer (hosts/wsl-memory in the daemon) rather than saying it again.
const { needs } = useNeeds();
const wslCardWaits = computed(() => {
    const host = advice.value?.here.host?.name;
    return (
        host !== undefined &&
        needs.value.some((need) => isOpenNeed(need) && need.subject.kind === `wsl-memory` && parseHostConnection(need.subject.device).card === host)
    );
});
const tip = computed(() => (advice.value === undefined ? undefined : hostTip(advice.value.here, wslCardWaits.value)));

// What its × says: an offer is turned down, a reading is put away.
const putAway = computed(() => {
    if (view.value?.kind === `offer`) {
        return t(`chat.fleetAdvice.notNow`);
    }
    return view.value?.kind === `status` ? t(`chat.fleetAdvice.dismiss`) : undefined;
});

// Here for good on this draft: neither the offer nor an automatic move comes back for it, nor what a press came to.
const keepHere = (): void => {
    freeing.clear();
    draft.value.dismissed = true;
    if (draft.value.by === `fleet` && placeConversation(conversation, {})) {
        draft.value.by = `person`;
        emit(`placed`);
    }
};
</script>

<template>
    <ChatDockLine
        v-if="updating !== undefined"
        seat="fleet"
        :about="`update:${updating.runner}`"
        icon="spinner"
        spin
        tone="busy"
        :title="t(`chat.fleetAdvice.updating`, { machine: updating.name })"
        prose
    />
    <ChatDockLine v-else-if="view !== undefined" seat="fleet" :about="view.kind" icon="desktop" tone="quiet" :title="freeText ?? updateText ?? view.text" prose :hint="tip">
        <template v-if="view.kind === `offer` || view.kind === `moved` || offerFree || offerUpdate" #actions>
            <Button v-if="offerFree" tier="boring" size="small" thumb :loading="freeingNow" @click="freeing.press">
                {{ t(`chat.fleetAdvice.freeMemory`) }}
            </Button>
            <Button v-if="view.kind === `offer`" tier="accent" size="small" thumb @click="start(view.machine.runner)">
                {{ t(`chat.fleetAdvice.startThere`, { machine: view.machine.name }) }}
            </Button>
            <Button v-else-if="view.kind === `moved`" size="small" thumb tier="quiet" @click="keepHere">{{ t(`chat.fleetAdvice.keepHere`) }}</Button>
            <Button v-else-if="offerUpdate && outdated !== undefined" size="small" thumb tier="boring" @click="update.press(outdated)">
                {{ t(`ui.action.update`) }}
            </Button>
        </template>
        <template v-if="putAway !== undefined" #tail><ChatDockDismiss :label="putAway" @click="keepHere" /></template>
    </ChatDockLine>
    <!-- A press that took this machine back to calm takes the offer away with it: what it came to stays until waved away. -->
    <ChatDockLine v-else-if="freeText !== undefined" seat="fleet" about="freed" icon="desktop" tone="quiet" :title="freeText" prose>
        <template v-if="!freeingNow" #tail><ChatDockDismiss :label="t(`chat.fleetAdvice.dismiss`)" @click="freeing.clear" /></template>
    </ChatDockLine>
</template>
