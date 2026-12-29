<script setup lang="ts">
import { computed, onUnmounted, watch } from "vue";
import { boxNameOf } from "../../../models/fleet/fleetScope";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { placeByHand } from "./pane/composerControls";
import { type BoxFleet, otherBoxes, subscribe as watchOtherBoxes } from "../../../models/sandbox/live/fleetAcross";
import { placedRunner } from "../../../models/placement/runnerPlacement";
import { Button, SectionHeader } from "@intentic/ui";
import { startAgent } from "../../../models/fleet/agentActions";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { useMoveHere } from "../session/chatPresses";
import { useT } from "@intentic/ui/i18n";
import { loadLine, seatLine } from "./fleet/fleetWords";
import PlaceRow from "./fleet/PlaceRow.vue";
import type { RunnerSeat } from "./fleet/runnerSeats";
import { useRunnerSeats } from "./fleet/useRunnerSeats";

// Where this conversation runs — three answers to one question:
//
// - This sandbox: the workspace on screen, on its own machine
// - A runner: a container on another of your computers, running this sandbox's workspace (only CPU/memory moves)
// - Another sandbox: a different workspace and machine entirely (the work's address moves)
//
// A remote conversation doesn't carry this box's open file, mentions, roles or account pick (turnRequest.ts
// spells out each omission); provider and model still cross. Offered only before the first turn, since placement
// latches with the branch then (Conversation.registered) and that box is the only one that can continue it.
// Every runner and sandbox is listed: one this chat cannot start on is dimmed, not selectable, and says why (runnerSeats.ts).
//
// Once it has latched the menu stops being a list of choices: rows that cannot be picked drew people into pressing each
// in turn before finding the one line that said why. It reads instead as where the chat runs, locked, the reason, and
// the way forward: a new agent, whose own menu is open again, or, for a chat on a runner, Move here, which brings it
// and its work to this sandbox.

const t = useT();

const emit = defineEmits<{ selected: [] }>();
const { conversation } = defineProps<{ conversation: Conversation }>();

// Each runner as this chat could use it, how full each machine is right now, and the one a new chat should start on while
// this one is busy (fleetAdvice.ts): read while the menu is open on a draft, the same query the composer's strip reads.
const { seats, advice, update, unread, retry } = useRunnerSeats(() => conversation);
const suggested = computed(() => advice.value?.suggestion?.runner);
const hereLine = computed(() => (advice.value === undefined ? t(`chat.chatPlacementMenu.runsOnMachineWorkspace`) : loadLine(advice.value.here)));

// Other boxes are read only while this menu is open, the switcher popover's own rule: this store polls every
// sandbox the account owns, so mounting only while watched is exactly what it's for.
onUnmounted(watchOtherBoxes());

const picked = computed(() => conversation.box.value);
const pickedRunner = computed(() => placedRunner(conversation));
// The board seeing this conversation settles its placement (Conversation.registered); a draft is the window.
const settled = computed(() => conversation.registered.value);

// The one hold a press ends, here as on the composer's strip: never under agents running there, whose machine it restarts.
const updatable = (seat: RunnerSeat): boolean => seat.hold === `outdated` && (seat.load?.agents ?? 0) === 0 && update.offers(seat.runner);
// How a press on it ended, while the runner is as old as before, in place of the reason that led to it.
const lineOf = (seat: RunnerSeat): string => {
    const run = update.last.value;
    return seat.hold === `outdated` && run?.kind === `ended` && run.runner === seat.runner ? run.text : seatLine(seat);
};

// A box that's never answered isn't offered: a turn posted to an absent daemon fails at the door.
const answering = (box: BoxFleet): boolean => box.state === `ready`;

const boxDetail = (box: BoxFleet): string =>
    box.state === `ready`
        ? t(`chat.chatPlacementMenu.boxReady`)
        : box.state === `reading`
          ? t(`chat.chatPlacementMenu.boxReading`)
          : t(`chat.chatPlacementMenu.boxAsleep`);

// Where a settled conversation runs, drawn as the one row it can be: named from the roster, not from anything stored on
// the conversation, so a later rename stays true.
const placedRow = computed(() => {
    if (picked.value !== undefined) {
        const box = otherBoxes.value.find((candidate) => candidate.sandbox.id === picked.value);
        return {
            icon: `boxes` as const,
            name: boxNameOf.value.get(picked.value) ?? t(`chat.chatPlacementMenu.anotherSandbox`),
            line: box === undefined ? undefined : boxDetail(box),
        };
    }
    if (pickedRunner.value !== undefined) {
        const seat = seats.value.find((candidate) => candidate.runner === pickedRunner.value);
        return { icon: `desktop` as const, name: seat?.name ?? pickedRunner.value, line: seat === undefined ? undefined : seatLine(seat) };
    }
    return { icon: `box` as const, name: t(`shared.thisSandbox`), line: hereLine.value };
});

// The way to work somewhere else: a fresh draft, whose own menu offers every place again.
const startElsewhere = (): void => {
    startAgent();
    emit(`selected`);
};

// A conversation latched to a runner can still come here with its work (the sandbox's runners/move-here.ts): the way on
// when that runner cannot take its turns any more, rather than a new agent told to pick the work up from this one.
const movable = computed(() => settled.value && picked.value === undefined && pickedRunner.value !== undefined && supportsRoute(`agents.moveHere`));
const { busy: moving, failure, operation, press: moveHere } = useMoveHere(() => conversation);
const moveFailure = computed(() => failure.value?.detail ?? failure.value?.title);
watch(() => operation.value?.state, (state) => {
    if (state === `done`) {
        emit(`selected`);
    }
});

const place = (at: { box?: string; runner?: string }): void => {
    if (placeByHand(conversation, at)) {
        emit(`selected`);
    }
};
</script>

<template>
    <div v-if="settled" class="flex flex-col p-1">
        <div class="ui-row-select-on flex items-start gap-2 rounded-lg px-2.5 py-1.5 max-md:py-3">
            <Icon :name="placedRow.icon" data-select-glyph class="text-xs text-subtle" />
            <span class="flex min-w-0 flex-1 flex-col">
                <span data-select-title class="truncate text-sm text-content md:text-xs">{{ placedRow.name }}</span>
                <span v-if="placedRow.line !== undefined" class="text-2xs text-subtle">{{ placedRow.line }}</span>
            </span>
            <Icon name="lock" class="shrink-0 text-2xs text-subtle" :aria-label="t(`chat.chatPlacementMenu.fixedAria`)" />
        </div>
        <p class="px-2.5 pb-2 pt-2 text-2xs text-subtle">{{ movable ? t(`chat.chatPlacementMenu.fixedNoteRunner`) : t(`chat.chatPlacementMenu.fixedNote`) }}</p>
        <div class="mx-2.5 mb-1.5 flex flex-wrap gap-1.5">
            <Button v-if="movable" size="small" tier="accent" :label="t(`chat.chatPlacementMenu.moveHere`)" :loading="moving" :disabled="moving" @click="moveHere()">
                <template #icon><Icon name="box" /></template>
            </Button>
            <Button size="small" :tier="movable ? `boring` : `accent`" :label="t(`chat.words.newAgent`)" @click="startElsewhere">
                <template #icon><Icon name="plus" /></template>
            </Button>
        </div>
        <p v-if="moveFailure !== undefined" role="alert" class="px-2.5 pb-1.5 text-2xs text-danger">{{ moveFailure }}</p>
    </div>
    <div v-else class="flex flex-col p-1">
        <PlaceRow
            icon="box"
            :name="t(`shared.thisSandbox`)"
            :line="hereLine"
            :standing="advice?.here.standing"
            :picked="picked === undefined && pickedRunner === undefined"
            @pick="place({})"
        />
        <PlaceRow
            v-for="seat in seats"
            :key="seat.runner"
            icon="desktop"
            :name="seat.name"
            :line="lineOf(seat)"
            :standing="seat.hold === undefined ? seat.load?.standing : undefined"
            :picked="pickedRunner === seat.runner"
            :held="seat.hold !== undefined"
            @pick="place({ runner: seat.runner })"
        >
            <!-- The machine the fleet would start this chat on, said where the person is already choosing. -->
            <template v-if="suggested === seat.runner" #mark>
                <span class="shrink-0 rounded-full bg-primary-500/15 px-1.5 text-2xs font-medium text-link">{{ t(`chat.fleetAdvice.suggested`) }}</span>
            </template>
            <template v-if="updatable(seat)" #action>
                <Button size="small" tier="boring" class="mr-1.5 shrink-0" @click="update.press(seat)">{{ t(`ui.action.update`) }}</Button>
            </template>
        </PlaceRow>
        <div v-if="unread" class="flex items-center gap-2 px-2.5 py-1.5" role="alert">
            <span class="min-w-0 flex-1 text-2xs text-danger">{{ t(`chat.runnerSeats.unread`) }}</span>
            <Button size="small" tier="boring" class="shrink-0" @click="retry()">{{ t(`ui.action.tryAgain`) }}</Button>
        </div>

        <!-- Other workspaces on this account, under their own heading (a bigger step than the rows above); absent on a single-sandbox account. -->
        <template v-if="otherBoxes.length > 0">
            <SectionHeader :label="t(`chat.chatPlacementMenu.otherSandboxes`)" density="dense" class="mt-1 px-2.5 pb-0.5 pt-1.5" />
            <PlaceRow
                v-for="box in otherBoxes"
                :key="box.sandbox.id"
                icon="boxes"
                :name="box.sandbox.name"
                :line="boxDetail(box)"
                :picked="picked === box.sandbox.id"
                :held="!answering(box)"
                @pick="place({ box: box.sandbox.id })"
            />
            <!-- Said once under the section, not per row: the whole difference from this sandbox and its runners is what a remote turn is served by. -->
            <p class="px-2.5 py-1 text-2xs text-subtle">
                {{ t(`chat.chatPlacementMenu.turnRunsStreamsBack`) }}
            </p>
        </template>

        <p v-if="seats.length === 0 && otherBoxes.length === 0 && !unread" class="px-2.5 py-1.5 text-2xs text-subtle">
            {{ t(`chat.chatPlacementMenu.noRunnersYetAdd`) }}
        </p>
    </div>
</template>
