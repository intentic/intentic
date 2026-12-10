<script setup lang="ts">
import { Icon, SandboxLogo, toneWash, ui } from "@intentic/ui";
import { formatBinaryBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, useTemplateRef } from "vue";
import type { PlacedSandbox } from "../../../models/sandbox/devices/placement/devicePlacement";
import MoveProgressLine from "./MoveProgressLine.vue";
import type { MoveRun } from "./useSandboxMove";

// ONE SANDBOX ON THE PLACEMENT BOARD, a plate that can be picked up and carried to another computer's column. Its face
// is what a reader weighs a move by: its logo and name, what it takes now (memory while it runs, the bytes a move would
// copy), the GPU it asks for, and whether it is the sandbox serving this page. Under that, at most one more line, in
// order: its move while one runs or failed, else a hint the readings support, and a quiet way back to the computer still
// keeping its copy. The arrow is "Move to…", the drag's keyboard and touch twin.

const t = useT();

const {
    sandbox,
    image = null,
    hint,
    back,
    run,
    dimmed = false,
    ghost = false,
} = defineProps<{
    sandbox: PlacedSandbox;
    image?: string | null;
    hint?: string | undefined;
    /** The computer still keeping its copy, which "Move back" names. */
    back?: string | undefined;
    run?: MoveRun | undefined;
    /** Picked up or staged elsewhere: it stays where it is, faded, until the move lands. */
    dimmed?: boolean;
    /** Where a staged move would put it: an outline of the card, nothing to press. The look's dashed rule without the
     *  ornament a look may draw in an empty place (Sanctum's lotus): this is the card itself, not room for one. */
    ghost?: boolean;
}>();

const emit = defineEmits<{ grab: [event: PointerEvent, card: HTMLElement]; moveTo: [anchor: HTMLElement]; moveBack: []; dismiss: [] }>();

const card = useTemplateRef<HTMLElement>(`card`);
const moving = computed(() => run?.state === `running`);
const movable = computed(() => !ghost && !moving.value);

const usage = computed(() => {
    const memory = !sandbox.running
        ? t(`sandbox.placement.stopped`)
        : sandbox.memoryBytes === undefined
          ? t(`sandbox.placement.memoryUnreported`)
          : sandbox.memoryMeasured
            ? t(`sandbox.placement.memory`, { size: formatBinaryBytes(sandbox.memoryBytes) })
            : t(`sandbox.placement.memoryUpTo`, { size: formatBinaryBytes(sandbox.memoryBytes) });
    const disk = sandbox.diskBytes === undefined ? t(`sandbox.placement.diskUnreported`) : t(`sandbox.placement.disk`, { size: formatBinaryBytes(sandbox.diskBytes) });
    return `${memory} · ${disk}`;
});

// A press on the card's own buttons is theirs; anywhere else on the plate picks it up.
const grab = (event: PointerEvent): void => {
    if (!movable.value || card.value === null || (event.target instanceof Element && event.target.closest(`button, a`) !== null)) {
        return;
    }
    emit(`grab`, event, card.value);
};
// A finger held on the card lifts it, so the phone's own long-press menu must not open over it.
const held = (event: MouseEvent): void => {
    if (movable.value && event instanceof PointerEvent && event.pointerType === `touch`) {
        event.preventDefault();
    }
};
const moveTo = (event: MouseEvent): void => {
    if (event.currentTarget instanceof HTMLElement) {
        emit(`moveTo`, event.currentTarget);
    }
};
</script>

<template>
    <article
        ref="card"
        class="flex min-w-0 select-none flex-col gap-1 rounded-lg px-3 py-2.5 transition-opacity"
        :class="[ghost ? `ui-card-dashed bg-none` : `ui-card`, movable ? `cursor-grab touch-manipulation active:cursor-grabbing` : ``, dimmed ? `opacity-40` : ``]"
        :aria-label="sandbox.name"
        @pointerdown="grab"
        @contextmenu="held"
    >
        <div class="flex min-w-0 items-center gap-2">
            <SandboxLogo :image="image" :name="sandbox.name" :size="20" />
            <span class="min-w-0 flex-1 truncate text-sm font-medium" :class="ghost ? `text-muted` : `text-content`">{{ sandbox.name }}</span>
            <span v-if="sandbox.self" :class="toneWash(`info`, `shrink-0 rounded px-1.5 text-2xs font-medium leading-5`)">{{ t(`sandbox.placement.here`) }}</span>
            <span v-if="sandbox.gpu" class="shrink-0 rounded bg-content/5 px-1.5 text-2xs font-medium leading-5 text-muted">{{ t(`sandbox.placement.gpu`) }}</span>
            <button
                v-if="movable"
                v-tooltip.top="t(`sandbox.placement.moveTo`)"
                type="button"
                :class="ui.iconButton({ size: `xs` }, `-my-1 -mr-1.5 shrink-0`)"
                :aria-label="t(`sandbox.placement.moveTo`)"
                aria-haspopup="menu"
                @click="moveTo"
            >
                <Icon name="arrow-right" class="text-2xs" />
            </button>
        </div>
        <p class="truncate text-xs text-muted">{{ usage }}</p>
        <MoveProgressLine v-if="run" :run="run" class="mt-1" @dismiss="emit(`dismiss`)" />
        <template v-if="!ghost && run?.state !== `running` && run?.state !== `failed`">
            <p v-if="hint" class="text-xs text-subtle">{{ hint }}</p>
            <button v-if="back" type="button" :class="ui.textButton({ tone: `quiet`, flush: true }, `mt-0.5 self-start`)" @click="emit(`moveBack`)">
                <Icon name="undo" class="text-2xs" aria-hidden="true" />{{ t(`sandbox.placement.moveBack`, { to: back }) }}
            </button>
        </template>
    </article>
</template>
