<script setup lang="ts">
import { BrandMark, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, ref, shallowRef, useTemplateRef, watch } from "vue";
import { RouterLink } from "vue-router";
import { slugOfDaemonUrl } from "@intentic/sandbox-run/slug";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { deviceRoute } from "../../../models/sandbox/devices/deviceLinks";
import { lastSeenNote } from "../../../models/sandbox/devices/deviceFacts";
import { machineMark, type MachineRow } from "../../../models/sandbox/devices/deviceRows";
import {
    blockerWords,
    type FoldedComputer,
    hintWords,
    type MeterChange,
    moveBackTo,
    moveNeed,
    type MoveTarget,
    moveTargets,
    moveVerdict,
    nightHint,
    nightWords,
    type PlacedSandbox,
    type PlacementColumn as Column,
    placementHint,
    placementOf,
    seatOf,
    takes,
} from "../../../models/sandbox/devices/placement/devicePlacement";
import EvacuateStrip from "./EvacuateStrip.vue";
import MovePicker from "./MovePicker.vue";
import MoveStrip from "./MoveStrip.vue";
import PlacementCard from "./PlacementCard.vue";
import PlacementColumn from "./PlacementColumn.vue";
import { usePlacementDrag } from "./usePlacementDrag";
import { type MoveAsk, useSandboxMove } from "./useSandboxMove";
import { useEvacuation } from "./useEvacuation";
import { evacuable, evacuationTargets } from "../../../models/sandbox/devices/placement/evacuation";

// THE DEVICES VIEW'S SECOND FACE (2026-12-09): which computer runs which sandbox, and a sandbox carried to the computer
// that suits it by dragging its card there. Each computer that can take a sandbox is a column (devicePlacement.ts), the one
// running this page first; the ones that cannot are a line each under them, with what fixes it. A card in the air makes
// every column say whether it would fit and show its room after the move; a drop, a "Move to…" pick or a "Move back"
// never moves anything, it stages the move, drawn as an outline in the target and the card faded where it stands, for
// the strip under the columns to say what will happen and run on "Move it" (useSandboxMove.ts). A running move is said on
// its card, and once it lands the re-read devices put the card in its new column. A column's "Move all to…" stages every
// sandbox on it for another computer the same way (useEvacuation.ts), said on its own strip in the same place.

const t = useT();

const { rows, ownSlug, readAt } = defineProps<{
    rows: readonly MachineRow[];
    ownSlug: string | undefined;
    /** When the reading landed; every computer is judged as of then. */
    readAt: number;
}>();

const placement = computed(() => placementOf(rows, ownSlug, readAt));
const move = useSandboxMove();
// Every sandbox off one computer ("Move all to…"): its staged plan and its runs.
const evacuation = useEvacuation();

// The account's own picture for each sandbox, by the slug its address carries.
const { sandboxes: account } = useSandbox();
const images = computed(() => new Map(account.value.map((sandbox) => [slugOfDaemonUrl(sandbox.daemonUrl), sandbox.image ?? null])));

const endOf = (column: Column): MoveAsk[`to`] => ({ key: column.key, hostId: column.hostId, name: column.label });

// Stages a move of the sandbox to the column, when that column takes it.
const stageTo = (slug: string, to: string): void => {
    const seat = seatOf(placement.value, slug);
    const target = placement.value.columns.find((column) => column.key === to);
    if (seat === undefined || target === undefined || !takes(moveVerdict(seat.sandbox, seat.column, target))) {
        return;
    }
    evacuation.cancel();
    move.stage({ slug, name: seat.sandbox.name, running: seat.sandbox.running, from: endOf(seat.column), to: endOf(target) });
};

const drag = usePlacementDrag({ drop: stageTo });
const grab = (event: PointerEvent, slug: string, card: HTMLElement): void => {
    move.cancel();
    evacuation.cancel();
    drag.begin(event, slug, card);
};

// The card being weighed: the one in the air, else the one staged, with where it stands.
const lifted = computed(() => (drag.dragging.value === undefined ? undefined : seatOf(placement.value, drag.dragging.value)));
const staged = computed(() => {
    const ask = move.staged.value;
    const seat = ask === undefined ? undefined : seatOf(placement.value, ask.slug);
    return ask === undefined || seat === undefined ? undefined : { ...seat, to: ask.to.key };
});
// A staged move the daemon refused weighs nothing: the strip says why, and no column foresees room it will not take.
const refused = computed(() => move.plan.value?.state === `ready` && !move.plan.value.answer.ok);
const weighed = computed(() => lifted.value ?? (refused.value ? undefined : staged.value));

// Every column answers while a card is in the air; once a move is staged only its target does, the rest go quiet.
const verdictOf = (column: Column) => {
    const at = weighed.value;
    if (at === undefined || (lifted.value === undefined && staged.value?.to !== column.key)) {
        return undefined;
    }
    return moveVerdict(at.sandbox, at.column, column);
};

// The room each column would have after the move: every column as if it took the card while it is in the air, the one
// target once it is staged; the source frees the memory it takes, and keeps its disk, since it keeps a stopped copy.
const changeOf = (column: Column, part: `memory` | `disk`): MeterChange => {
    const at = weighed.value;
    if (at === undefined) {
        return {};
    }
    if (column.key === at.column.key) {
        return part === `memory` ? { leaving: at.sandbox.memoryBytes ?? 0 } : {};
    }
    const target = lifted.value !== undefined || staged.value?.to === column.key;
    if (!target) {
        return {};
    }
    const need = moveNeed(at.sandbox, column);
    return { incoming: part === `memory` ? need.memoryBytes : (need.diskBytes ?? 0) };
};

const dimmed = (slug: string): boolean => lifted.value?.sandbox.slug === slug || staged.value?.sandbox.slug === slug;
// A card's own hint is its GPU; that its computer sleeps is true of every card on it, so the column says that once.
const hintOf = (sandbox: PlacedSandbox, column: Column): string | undefined => {
    const hint = placementHint(sandbox, column, placement.value.columns);
    return hint?.kind === `gpu` ? hintWords(hint) : undefined;
};
const noteOf = (column: Column): string | undefined => {
    const hint = nightHint(column, placement.value.columns);
    return hint === undefined ? undefined : nightWords(hint);
};
const backOf = (sandbox: PlacedSandbox, column: Column): Column | undefined => moveBackTo(sandbox, column, placement.value.columns);
const moveBack = (sandbox: PlacedSandbox, column: Column): void => {
    const back = backOf(sandbox, column);
    if (back !== undefined) {
        stageTo(sandbox.slug, back.key);
    }
};

// The strip stands under every column, so on a phone a pick or a drop would stage a move the reader cannot see: bring
// it into view as it opens, and again once the plan has grown it to its buttons.
const strip = useTemplateRef<HTMLElement>(`strip`);
watch(
    () => [move.staged.value, move.plan.value?.state] as const,
    async ([ask]) => {
        if (ask !== undefined) {
            await nextTick();
            strip.value?.scrollIntoView({ block: `nearest` });
        }
    },
);
const evacuateStrip = useTemplateRef<HTMLElement>(`evacuateStrip`);
watch(
    () => [evacuation.staged.value, evacuation.plan.value?.state] as const,
    async ([ask]) => {
        if (ask !== undefined) {
            await nextTick();
            evacuateStrip.value?.scrollIntoView({ block: `nearest` });
        }
    },
);

// "Move to…": one picker for the board, opened from whichever card asked, or from a column for "Move all to…".
const picking = shallowRef<{ readonly slug?: string; readonly column?: string; readonly anchor: HTMLElement } | undefined>(undefined);
const pickerOpen = ref(false);
const pickingSeat = computed(() => (picking.value?.slug === undefined ? undefined : seatOf(placement.value, picking.value.slug)));
const pickingColumn = computed(() => (picking.value?.column === undefined ? undefined : placement.value.columns.find((column) => column.key === picking.value?.column)));
const targets = computed<MoveTarget[]>(() => {
    if (pickingColumn.value !== undefined) {
        return evacuationTargets(placement.value, pickingColumn.value);
    }
    return pickingSeat.value === undefined ? [] : moveTargets(placement.value, pickingSeat.value.sandbox, pickingSeat.value.column);
});
const pickerHeader = computed(() => (pickingColumn.value === undefined ? undefined : t(`sandbox.placement.evacuate.pickerTitle`, { from: pickingColumn.value.label })));
const openPicker = (slug: string, anchor: HTMLElement): void => {
    picking.value = { slug, anchor };
    pickerOpen.value = true;
};
const picked = (target: MoveTarget): void => {
    const from = pickingColumn.value;
    if (from !== undefined && target.column !== undefined) {
        move.cancel();
        evacuation.stage({ from: endOf(from), to: endOf(target.column), sandboxes: from.sandboxes });
        return;
    }
    if (picking.value?.slug !== undefined) {
        stageTo(picking.value.slug, target.key);
    }
};

// "Move all to…" (useEvacuation.ts): every sandbox on a column for another computer, staged on its own strip.
const openEvacuation = (column: Column, anchor: HTMLElement): void => {
    move.cancel();
    evacuation.cancel();
    picking.value = { column: column.key, anchor };
    pickerOpen.value = true;
};
// A column whose sandboxes are already on their way offers it no second time.
const evacuating = (column: Column): boolean => evacuation.runFrom(column.key)?.state === `running`;
const legOf = (slug: string) => move.runOf(slug);
const hostOf = (slug: string): string | undefined => seatOf(placement.value, slug)?.column.hostId;

// A computer that takes no sandbox, as its line under the columns: why, and the press that fixes it.
const foldedWhy = (computer: FoldedComputer): string => {
    if (computer.blocker.kind === `offline`) {
        const seen = computer.machine.environments.map((side) => lastSeenNote(side.device)).find((note) => note !== undefined);
        return seen === undefined ? t(`sandbox.placement.offline`) : t(`sandbox.placement.offlineSeen`, { seen });
    }
    return t(`sandbox.placement.cantTake`, { why: blockerWords(computer.blocker) });
};
const foldedFix = (computer: FoldedComputer): string =>
    ({
        offline: t(`sandbox.placement.open`),
        "not-connected": t(`sandbox.placement.open`),
        unlisted: t(`sandbox.placement.open`),
        "manage-off": t(`sandbox.placement.turnOn`),
        "agent-old": t(`sandbox.placement.update`),
    })[computer.blocker.kind];
</script>

<template>
    <div class="flex flex-col gap-4">
        <p v-if="placement.columns.length === 0" :class="ui.emptyState()">{{ t(`sandbox.placement.noColumns`) }}</p>

        <!-- One column per computer: one on a phone, then as many as the width holds. Rows of a grid share a height, so
             a short column still offers its whole height to a drop. -->
        <div v-else class="@container">
            <div class="grid grid-cols-1 gap-3 @2xl:grid-cols-2 @5xl:grid-cols-3 @7xl:grid-cols-4">
                <PlacementColumn
                    v-for="column in placement.columns"
                    :key="column.key"
                    :column="column"
                    :read-at="readAt"
                    :verdict="verdictOf(column)"
                    :over="drag.over.value === column.key"
                    :memory="changeOf(column, `memory`)"
                    :disk="changeOf(column, `disk`)"
                    :note="noteOf(column)"
                    :evacuable="evacuable(placement, column)"
                    :evacuating="evacuating(column)"
                    @move-all="(anchor) => openEvacuation(column, anchor)"
                >
                    <PlacementCard
                        v-if="staged?.to === column.key"
                        :sandbox="staged.sandbox"
                        :image="images.get(staged.sandbox.slug)"
                        ghost
                    />
                    <PlacementCard
                        v-for="sandbox in column.sandboxes"
                        :key="sandbox.slug"
                        :sandbox="sandbox"
                        :image="images.get(sandbox.slug)"
                        :hint="hintOf(sandbox, column)"
                        :back="backOf(sandbox, column)?.label"
                        :run="move.runOf(sandbox.slug)"
                        :dimmed="dimmed(sandbox.slug)"
                        @grab="(event, card) => grab(event, sandbox.slug, card)"
                        @move-to="(anchor) => openPicker(sandbox.slug, anchor)"
                        @move-back="moveBack(sandbox, column)"
                        @dismiss="move.dismiss(sandbox.slug)"
                    />
                    <p v-if="column.sandboxes.length === 0 && staged?.to !== column.key" class="px-1 text-xs text-subtle">
                        {{ t(`sandbox.placement.empty`) }}
                    </p>
                </PlacementColumn>
            </div>
        </div>

        <div v-if="move.staged.value && move.plan.value" ref="strip" class="scroll-mb-4">
            <MoveStrip
                v-model:when-idle="move.whenIdle.value"
                :ask="move.staged.value"
                :plan="move.plan.value"
                @cancel="move.cancel"
                @confirm="move.confirm"
            />
        </div>

        <div v-if="evacuation.staged.value && evacuation.plan.value" ref="evacuateStrip" class="scroll-mb-4">
            <EvacuateStrip
                :ask="evacuation.staged.value"
                :plan="evacuation.plan.value"
                :leg-of="legOf"
                :host-of="hostOf"
                @cancel="evacuation.cancel"
                @confirm="evacuation.confirm"
            />
        </div>
        <EvacuateStrip
            v-for="run in evacuation.runs.value"
            :key="run.key"
            :run="run"
            :leg-of="legOf"
            :host-of="hostOf"
            @dismiss="evacuation.dismiss(run.progress?.key ?? ``)"
        />

        <!-- The computers that take no sandbox: a line each, not an empty column, with the one press that changes that. -->
        <ul v-if="placement.folded.length > 0" class="flex flex-col gap-1.5 px-1" :aria-label="t(`sandbox.placement.elsewhere`)">
            <li v-for="computer in placement.folded" :key="computer.key" class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                <BrandMark :size="16" :name="computer.label" :icon="machineMark(computer.machine).icon" :tint="machineMark(computer.machine).tint" :plain="true" :idle="true" />
                <span class="text-content">{{ computer.label }}</span>
                <span class="min-w-0 text-muted">{{ foldedWhy(computer) }}</span>
                <RouterLink :to="deviceRoute(computer.key)" :class="ui.textButton({ flush: true })">{{ foldedFix(computer) }}</RouterLink>
            </li>
        </ul>

        <MovePicker
            v-model="pickerOpen"
            :anchor="picking?.anchor"
            :name="pickingSeat?.sandbox.name ?? ``"
            :header="pickerHeader"
            :targets="targets"
            @pick="picked"
        />

        <!-- The card in the air: the card itself, so the drag reads as carrying it; `pointer-events-none` keeps the hit test
             on the column underneath. -->
        <div v-if="lifted" class="pointer-events-none fixed left-0 top-0 z-50 rotate-1" :style="drag.ghostStyle.value">
            <div class="rounded-lg shadow-lg">
                <PlacementCard :sandbox="lifted.sandbox" :image="images.get(lifted.sandbox.slug)" />
            </div>
        </div>
    </div>
</template>
