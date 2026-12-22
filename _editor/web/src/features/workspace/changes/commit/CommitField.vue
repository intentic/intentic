<script setup lang="ts">
import type { LandedMessageDraft } from "@intentic/sandbox-contract/schemas/agents";
import { growTextarea, type IconName, type Tip } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { canAnimate, FOLD_EASE, FOLD_MS, lessMotion } from "@intentic/ui/motion";
import { computed, ref, watch } from "vue";
import { useLayout } from "../../../../workbench/window/useLayout";
import { draftReport, type DraftReportRow } from "../changeOrigins";
import { draftRunning } from "../../../../models/changes/landedDraft";
import { t } from "@intentic/ui/i18n";
import { overdue, progressShare } from "../../../../components/progress/progress";
import { draftProgress, paceSamples } from "./draftPace";

// The box at the top of the Changes sidebar, shared by both halves of it: the developer's commit message
// (ReviewPanel.vue) and the maker's version name (save/SavePanel.vue). The two used to grow apart, one a field with
// its draft report on a line under it, the other a button with a sentence under it; one component is what keeps them
// one design.
//
// It is a composer, as the chat's is: one frame around the message and the caller's bar of presses (`#bar`), so the
// line that reports a commit, a push or a refusal starts on the message's own column instead of 9px left of it, under
// the frame's edge. With nothing to write (`bare`) there is no frame to sit in, and the bar stands alone on the panel's
// edge.
//
// The field reports a message being drafted for it inside itself: the newest step's glyph and clock sit at its right
// edge, the whole report rides that mark's hover, and the placeholder (the caller's words) names who is writing. While
// a model is out, the glyph is a ring filling against how long drafts usually take (draftPace.ts learns that; the fill is
// the one progress model's, components/progress/progress.ts), so the wait has an end in sight; past that, it stops
// promising and turns into a slow arc. A list
// of steps under the field used to grow a row per model asked and vanish with the message, so whatever sat under it
// jumped as it was reached.

const props = defineProps<{
    placeholder: string;
    // Whose message is being drafted; undefined when none is (or the field is the user's alone).
    draft?: LandedMessageDraft | undefined;
    // Heads the report's hover: whose work the message is for.
    draftTitle?: string | undefined;
    // The field's name for a screen reader, where the placeholder says something else (a suggestion, a wait).
    label?: string | undefined;
    // Nothing to write: no field and no frame, only the bar.
    bare?: boolean;
}>();
const message = defineModel<string>({ required: true });
const emit = defineEmits<{ submit: [] }>();

const layout = useLayout();

// Ticks only while the draft runs, so its in-flight step's clock actually moves.
const clock = useNow(() => draftRunning(props.draft));
// The step list while a draft runs, and the post-mortem after it fails; a draft that succeeded clears from here once
// its message is in the box, since the message is report enough. Not before: the outcome (the roster) and the message
// (the review) arrive on separate feeds, and dropping the mark first would take its room at the field's edge away and
// re-wrap the placeholder for the frames between them.
const rows = computed<readonly DraftReportRow[]>(() => {
    const draft = props.draft;
    return draft === undefined || (draft.outcome === `written` && message.value !== ``) ? [] : draftReport(draft, clock.value);
});
const line = computed<DraftReportRow | undefined>(() => rows.value.at(-1));
// Undefined until a draft has been timed, or between a refusal and the next ask: the step's own glyph says it then.
const pace = computed(() => {
    const progress =
        line.value?.status === `reading` || line.value?.status === `asking` ? draftProgress(props.draft, clock.value, paceSamples.value) : undefined;
    return progress?.expectedMs === undefined
        ? undefined
        : { share: progressShare(progress) ?? 0, overdue: overdue(progress), expectedMs: progress.expectedMs };
});
const seconds = (ms: number): string => `~${Math.max(1, Math.round(ms / 1000))}s`;
// The mark's words for a screen reader, which gets neither its glyph nor its hover.
const spoken = computed<string>(() =>
    line.value === undefined
        ? ``
        : [line.value.model, line.value.detail, line.value.elapsed, pace.value === undefined || pace.value.overdue ? undefined : `${Math.round(pace.value.share * 100)}%`]
              .filter((part) => part !== undefined)
              .join(` `),
);
const tip = computed((): Tip | undefined =>
    rows.value.length === 0
        ? undefined
        : {
              title: props.draftTitle ?? ``,
              rows: [
                  ...rows.value.map((row) => ({
                      label: row.model ?? row.detail ?? ``,
                      value: [row.model === undefined ? undefined : row.detail, row.elapsed].filter((part) => part !== undefined).join(` · `),
                      tone: row.status === `failed` ? (`warning` as const) : undefined,
                  })),
                  ...(pace.value === undefined ? [] : [{ label: t(`workspace.changeOrigins.usually`), value: seconds(pace.value.expectedMs), tone: undefined }]),
              ],
          },
);

// One glyph and colour per row status. A refusal mid-chain isn't an error (the fallback is working); only a draft that
// ends with nothing is amber.
const STEP_MARKS: Record<DraftReportRow[`status`], { icon: IconName; spin?: boolean; tone: string }> = {
    reading: { icon: `spinner`, spin: true, tone: `text-subtle` },
    asking: { icon: `spinner`, spin: true, tone: `text-link` },
    answered: { icon: `check`, tone: `text-success` },
    refused: { icon: `times`, tone: `text-subtle` },
    skipped: { icon: `forward`, tone: `text-subtle` },
    failed: { icon: `exclamation-triangle`, tone: `text-warning` },
};

// The ring's circle: r 6 in a 16 box, stroked 2, so it sits in the glyph's own 1em square.
const RING = 2 * Math.PI * 6;

// A textarea, not an input, since a message can carry a release-note trailer as a body. Measured via `scrollHeight`,
// not counted newlines — a single wrapped line is still one line to `split`. Eight lines at this box's font/padding,
// matching the composer's own ceiling (ChatPane), scaled to the sidebar.
const MAX_HEIGHT = 142;
const box = ref<HTMLTextAreaElement | null>(null);
// A change of more than this is text arriving or leaving whole (a chip's message filling the box, a commit clearing it),
// not typing, which moves the box a line at a time and has to keep up with the caret. 1.5 lines at 16.5px.
const SLIDE_PX = 25;
// A fill or a clear eases the box between its two heights instead of snapping, so the bar and the list under it slide
// rather than jump five lines in one frame. `height`, not a FLIP: the box is the one thing that resizes, and what it
// pushes is the rest of a sidebar, cheap to lay out for the few frames it takes. The slide is cancelled before measuring,
// since a box held at its animated height would report that height back as its content's.
let slide: Animation | undefined;
const grow = (): void => {
    const element = box.value;
    slide?.cancel();
    const before = element?.offsetHeight ?? 0;
    growTextarea(element, MAX_HEIGHT);
    const after = element?.offsetHeight ?? 0;
    if (!canAnimate(element) || before === 0 || Math.abs(after - before) < SLIDE_PX || lessMotion()) {
        return;
    }
    slide = element.animate([{ height: `${before}px` }, { height: `${after}px` }], { duration: FOLD_MS, easing: FOLD_EASE });
};
// Watched, not `@input`: most of what fills this box isn't typing (a chip fill, a clear, a sandbox switch). Sidebar
// width, the placeholder and the mark are in the list too, since a re-wrap, a longer placeholder and the room the mark
// keeps at the field's edge all change the needed height.
watch([box, message, () => props.placeholder, layout.sidebarWidth, () => line.value !== undefined], grow, { flush: `post` });

// A press on the bar leaves the caret where it was: the frame lights for whoever is writing in it, and it used to light
// for a click on Commit and go out again as the press was held. Its own padding puts the caret in the message.
const holdCaret = (event: MouseEvent): void => {
    event.preventDefault();
    if (event.target === event.currentTarget) {
        box.value?.focus();
    }
};

defineExpose({ focus: (): void => box.value?.focus() });
</script>

<template>
    <!-- Bare, the bar's line is loose text in the panel: 4px in from the panel's 8px edge puts it on the 12px column the
         sidebar header's tabs ("Files") and the panel's other loose lines start on, not against the rail. -->
    <div v-if="bare" class="pl-1"><slot name="bar" /></div>
    <!-- A press on the frame's own padding puts the caret in the message, as a click inside a field would. -->
    <div v-else class="ui-field-shell flex min-w-0 flex-col" @mousedown.self.prevent="box?.focus()">
        <div class="relative">
            <!-- allow(tailwind): eight rows exactly: 8 x 16.5px (text-xs at leading-snug) + 10px of pt-1.5/pb-1. max-h-36
                 (144px) would add a 2px sliver of a ninth row under the eighth, which is the visual bug this number was
                 picked to avoid. The frame owns the edge, so the field has none, and px-2 is the column the bar's line
                 starts on too. -->
            <textarea
                ref="box"
                v-model="message"
                rows="1"
                :placeholder="placeholder"
                :aria-label="label"
                class="field-bare block max-h-[142px] w-full min-w-0 resize-none overflow-y-auto px-2 pt-1.5 pb-1 leading-snug md:text-xs"
                :class="line ? `pr-18` : undefined"
                @keydown.ctrl.enter="emit(`submit`)"
                @keydown.meta.enter="emit(`submit`)"
            ></textarea>
            <span
                v-if="line"
                class="absolute top-1/2 right-2 flex -translate-y-1/2 items-center gap-1 whitespace-nowrap text-2xs"
                v-tooltip.right="tip"
                @click="box?.focus()"
            >
                <!-- Overdue, the HTML box turns rather than the arc: Chromium composites a transform on an SVG element only at an
                     effective zoom of 1, which a display scaled to 125% never is (Icon.vue). -->
                <span v-if="pace" class="inline-flex" :class="pace.overdue ? `motion-safe:animate-spin` : undefined">
                    <svg viewBox="0 0 16 16" class="size-[1.1em] -rotate-90 text-2xs" :class="STEP_MARKS[line.status].tone" aria-hidden="true">
                        <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="2" class="opacity-25" />
                        <!-- Past the usual time a quarter arc turns instead: still working, no longer a promise. -->
                        <circle
                            v-if="pace.overdue"
                            cx="8"
                            cy="8"
                            r="6"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="2"
                            stroke-linecap="round"
                            :stroke-dasharray="`${RING / 4} ${RING}`"
                        />
                        <!-- Eased over the clock's one-second tick, so the fill moves continuously rather than in steps. -->
                        <circle
                            v-else
                            cx="8"
                            cy="8"
                            r="6"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="2"
                            stroke-linecap="round"
                            :stroke-dasharray="RING"
                            :stroke-dashoffset="RING * (1 - pace.share)"
                            class="transition-[stroke-dashoffset] duration-1000 ease-linear"
                        />
                    </svg>
                </span>
                <Icon v-else :name="STEP_MARKS[line.status].icon" :spin="STEP_MARKS[line.status].spin" class="text-2xs" :class="STEP_MARKS[line.status].tone" />
                <span v-if="line.elapsed !== undefined" class="tabular-nums text-subtle" aria-hidden="true">{{ line.elapsed }}</span>
                <span class="sr-only">{{ spoken }}</span>
            </span>
        </div>
        <!-- The bar, inside the frame: its line on the message's column (pl-2), its presses a step in from the edge, and the same 4px above it as below so it never touches the message. -->
        <div class="pt-1 pb-1 pl-2 pr-1" @mousedown="holdCaret">
            <slot name="bar" />
        </div>
    </div>
</template>
