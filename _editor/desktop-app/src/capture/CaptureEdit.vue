<script setup lang="ts">
import { Button, Icon, type IconName, SandboxLogo, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { keyCap } from "@intentic/ui/keys";
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, useTemplateRef, watch } from "vue";
import { type Area, between, type Handle, HANDLES, has, LEAST, moved, plateBy, type Point, resized, type Size } from "./area";
import { type Destination, keepDrawn, leave } from "./capture";
import {
    begun,
    boundsOf,
    type Colour,
    COLOURS,
    counted,
    done,
    draw,
    FONT_SIZE,
    inOrder,
    LEADING,
    type Mark,
    markAt,
    type MarkKind,
    packed,
    readMarks,
    redone,
    shifted,
    TOOLS,
    undone,
} from "./marks";
import { PLATE } from "./plate";

/* DRAWING ON IT, where it lies: the frame has handles, and one bar by it holds the tools, each with its key. What is drawn can be
   picked up, moved and taken off again until the picture is copied, and gone on with after that from its card. */

const {
    picture,
    size,
    dense,
    room,
    whole,
    area,
    marks = `[]`,
    sandbox,
    also,
} = defineProps<{
    picture: HTMLCanvasElement;
    size: Size;
    dense: number;
    room: Size;
    whole: boolean;
    area: Area;
    marks?: string | undefined;
    sandbox: Destination | undefined;
    also: boolean;
}>();

const t = useT();

const crop = shallowRef<Area>(area);
const history = shallowRef(begun(readMarks(marks)));
const now = computed(() => history.value.now);
const tool = ref<MarkKind | `move`>(`arrow`);
const colour = ref<Colour>(COLOURS[0]);
const draft = shallowRef<Mark>();
const picked = ref(-1);
const goes = ref(also);
const isBusy = ref(false);
const isCtrl = ref(false);
const drawnOn = computed(() => goes.value || isCtrl.value);

const ICONS: Readonly<Record<MarkKind, IconName>> = {
    arrow: `arrow-up-right`,
    box: `square`,
    pen: `pencil`,
    highlight: `mark-highlight`,
    text: `mark-text`,
    step: `mark-step`,
    hide: `mark-hide`,
};
const COLOUR_NAMES: Readonly<Record<Colour, string>> = {
    "#f04438": `red`,
    "#f5b83d": `yellow`,
    "#3fb768": `green`,
    "#3e8ef7": `blue`,
    "#ffffff": `white`,
};

const does = (next: readonly Mark[]): void => {
    history.value = done(history.value, counted(next));
};
const picks = (next: MarkKind | `move`): void => {
    settles();
    tool.value = next;
    picked.value = -1;
};
const colours = (next: Colour): void => {
    colour.value = next;
    if (picked.value >= 0) {
        does(now.value.map((mark, nth) => (nth === picked.value ? { ...mark, colour: next } : mark)));
    }
};
const removes = (): void => {
    if (picked.value >= 0) {
        does(now.value.filter((_, nth) => nth !== picked.value));
        picked.value = -1;
    }
};
const goesBack = (to: typeof undone): void => {
    picked.value = -1;
    history.value = to(history.value);
};

/* DRAWN over the picture, as it will be in it. */

const sheet = useTemplateRef<HTMLCanvasElement>(`sheet`);
const lifted = shallowRef<{ readonly nth: number; readonly mark: Mark }>();
const shown = computed(() => {
    const all = now.value.map((mark, nth) => (nth === lifted.value?.nth ? lifted.value.mark : mark));
    return draft.value === undefined ? all : counted([...all, draft.value]);
});
const paints = (): void => {
    const pen = sheet.value?.getContext(`2d`);
    if (pen === null || pen === undefined) {
        return;
    }
    pen.clearRect(0, 0, size[0], size[1]);
    for (const mark of inOrder(shown.value)) {
        draw(pen, mark, picture, dense);
    }
};
watch(shown, paints);
onMounted(paints);

/* WORDS, typed where they will stand. */

const typing = shallowRef<{ readonly at: Point; readonly words: string }>();
const field = useTemplateRef<HTMLTextAreaElement>(`field`);
const settles = (): void => {
    const said = typing.value;
    typing.value = undefined;
    if (said !== undefined && said.words.trim() !== ``) {
        does([...now.value, { kind: `text`, colour: colour.value, at: said.at, words: said.words.trimEnd() }]);
    }
};
const typed = (event: KeyboardEvent): void => {
    event.stopPropagation();
    if (event.key === `Escape`) {
        typing.value = undefined;
    } else if (event.key === `Enter` && !event.shiftKey) {
        event.preventDefault();
        settles();
    }
};

/* THE POINTER. */

const root = useTemplateRef<HTMLElement>(`root`);
/** What is going on under it. */
let drag: { readonly from: Point; readonly crop?: Area; readonly handle?: Handle; readonly nth?: number } | undefined;
const pointed = (event: PointerEvent): Point => {
    const { left, top } = root.value!.getBoundingClientRect();
    return { x: (event.clientX - left) * dense, y: (event.clientY - top) * dense };
};

const began = (at: Point): Mark | undefined => {
    const own = { colour: colour.value };
    switch (tool.value) {
        case `arrow`:
            return { ...own, kind: `arrow`, from: at, to: at };
        case `box`:
        case `hide`:
            return { ...own, kind: tool.value, area: { x: at.x, y: at.y, width: 0, height: 0 } };
        case `pen`:
        case `highlight`:
            return { ...own, kind: tool.value, points: [at] };
        case `step`:
            return { ...own, kind: `step`, at, nth: 0 };
        default:
            return undefined;
    }
};
const went = (mark: Mark, from: Point, to: Point, isStraight: boolean): Mark => {
    switch (mark.kind) {
        case `arrow`:
            return { ...mark, to };
        case `box`:
        case `hide`:
            return { ...mark, area: between(from, to, size, isStraight) };
        case `pen`:
        case `highlight`:
            // A marker held with Shift runs along the line.
            return { ...mark, points: isStraight ? [from, { x: to.x, y: from.y }] : [...mark.points, to] };
        case `step`:
            return { ...mark, at: to };
        default:
            return mark;
    }
};
const isWorth = (mark: Mark): boolean => {
    if (mark.kind === `arrow`) {
        return Math.hypot(mark.to.x - mark.from.x, mark.to.y - mark.from.y) > LEAST * 2 * dense;
    }
    if (mark.kind === `box` || mark.kind === `hide`) {
        return mark.area.width > LEAST * dense && mark.area.height > LEAST * dense;
    }
    return true;
};

const down = (event: PointerEvent, handle?: Handle): void => {
    if (event.button !== 0 || isBusy.value) {
        return;
    }
    if (typing.value !== undefined) {
        settles();
        return;
    }
    root.value!.setPointerCapture(event.pointerId);
    const at = pointed(event);
    if (handle !== undefined) {
        drag = { from: at, crop: crop.value, handle };
        return;
    }
    if (tool.value === `text`) {
        typing.value = { at: { x: at.x, y: at.y - (FONT_SIZE * LEADING * dense) / 2 }, words: `` };
        // After the press, which would take the keyboard from it.
        void nextTick(() => field.value?.focus());
        event.preventDefault();
        return;
    }
    if (tool.value === `move`) {
        const nth = markAt(now.value, at, dense);
        picked.value = nth;
        if (nth >= 0) {
            drag = { from: at, nth };
            colour.value = now.value[nth]!.colour;
        } else if (has(crop.value, at)) {
            drag = { from: at, crop: crop.value };
        }
        return;
    }
    drag = { from: at };
    draft.value = began(at);
};
const move = (event: PointerEvent): void => {
    isCtrl.value = event.ctrlKey;
    if (drag === undefined) {
        return;
    }
    const at = pointed(event);
    const by = { x: at.x - drag.from.x, y: at.y - drag.from.y };
    if (drag.crop !== undefined) {
        crop.value = drag.handle === undefined ? moved(drag.crop, by, size) : resized(drag.crop, drag.handle, by, size);
    } else if (drag.nth !== undefined) {
        lifted.value = { nth: drag.nth, mark: shifted(now.value[drag.nth]!, by) };
    } else if (draft.value !== undefined) {
        draft.value = went(draft.value, drag.from, at, event.shiftKey);
    }
};
const up = (event: PointerEvent): void => {
    // Where it is let go counts: the last few moves of a quick hand may not have been told.
    if (drag !== undefined && draft.value?.kind !== `pen` && draft.value?.kind !== `highlight`) {
        move(event);
    }
    const [mark, moving] = [draft.value, lifted.value];
    drag = undefined;
    draft.value = undefined;
    lifted.value = undefined;
    if (moving !== undefined) {
        does(now.value.map((was, nth) => (nth === moving.nth ? moving.mark : was)));
    } else if (mark !== undefined && isWorth(mark)) {
        does([...now.value, mark]);
    }
};

/* DONE. */

const finishes = async (isAlso: boolean): Promise<void> => {
    settles();
    if (isBusy.value) {
        return;
    }
    isBusy.value = true;
    try {
        await document.fonts.ready;
        await keepDrawn(await packed(picture, crop.value, now.value, dense), crop.value, JSON.stringify(now.value), isAlso);
    } catch (error) {
        console.error(`[capture]`, error);
        isBusy.value = false;
    }
};
const presses = (event: MouseEvent): Promise<void> => finishes(goes.value || event.ctrlKey);

const pressed = (event: KeyboardEvent): void => {
    isCtrl.value = event.ctrlKey;
    if (typing.value !== undefined) {
        return;
    }
    const key = event.key.toLowerCase();
    const held = event.ctrlKey || event.metaKey;
    const found = TOOLS.find((one) => one.key === key);
    if (held && key === `z`) {
        goesBack(event.shiftKey ? redone : undone);
    } else if (held && key === `y`) {
        goesBack(redone);
    } else if (event.key === `Enter`) {
        void finishes(goes.value || event.ctrlKey);
    } else if (held && key === `c`) {
        void finishes(goes.value);
    } else if (event.key === `Delete` || event.key === `Backspace`) {
        removes();
    } else if (event.key === `Escape`) {
        // What was drawn is not lost to one press: it lets go of the tool first.
        if (tool.value === `move`) {
            void leave();
        } else {
            picks(`move`);
        }
    } else if (!held && key === `m`) {
        picks(`move`);
    } else if (!held && found !== undefined) {
        picks(found.kind);
    } else {
        return;
    }
    event.preventDefault();
};
const released = (event: KeyboardEvent): void => {
    isCtrl.value = event.ctrlKey;
};
onMounted(() => {
    window.addEventListener(`keydown`, pressed);
    window.addEventListener(`keyup`, released);
});
onUnmounted(() => {
    window.removeEventListener(`keydown`, pressed);
    window.removeEventListener(`keyup`, released);
});

/* WHERE THINGS ARE, in the screen's pixels. */

const css = (of: Area): Area => ({ x: of.x / dense, y: of.y / dense, width: of.width / dense, height: of.height / dense });
const box = (of: Area): Record<string, string> => ({ left: `${of.x}px`, top: `${of.y}px`, width: `${of.width}px`, height: `${of.height}px` });
const frame = computed(() => css(crop.value));
const high = computed(() => size[1] / dense);
const dimmed = computed((): Area[] => {
    const [f, width, height] = [frame.value, room[0], whole ? high.value : room[1]];
    return [
        { x: 0, y: 0, width, height: f.y },
        { x: 0, y: f.y, width: f.x, height: f.height },
        { x: f.x + f.width, y: f.y, width: width - f.x - f.width, height: f.height },
        { x: 0, y: f.y + f.height, width, height: height - f.y - f.height },
    ];
});
const pickedBox = computed(() => {
    const mark = lifted.value?.mark ?? now.value[picked.value];
    return mark === undefined ? undefined : css(boundsOf(mark, dense));
});
const SPOTS: Readonly<Record<Handle, string>> = {
    nw: `-top-1.5 -left-1.5 cursor-nwse-resize`,
    n: `-top-1.5 left-1/2 -translate-x-1/2 cursor-ns-resize`,
    ne: `-top-1.5 -right-1.5 cursor-nesw-resize`,
    e: `top-1/2 -right-1.5 -translate-y-1/2 cursor-ew-resize`,
    se: `-right-1.5 -bottom-1.5 cursor-nwse-resize`,
    s: `-bottom-1.5 left-1/2 -translate-x-1/2 cursor-ns-resize`,
    sw: `-bottom-1.5 -left-1.5 cursor-nesw-resize`,
    w: `top-1/2 -left-1.5 -translate-y-1/2 cursor-ew-resize`,
};

const bar = useTemplateRef<HTMLElement>(`bar`);
const plate = shallowRef<Size>([600, 46]);
onMounted(() => {
    if (bar.value !== null) {
        plate.value = [bar.value.offsetWidth, bar.value.offsetHeight];
    }
});
const barAt = computed(() => {
    // All of a page is scrolled: the bar stays at the foot of the screen.
    const of = whole ? { x: 0, y: 0, width: room[0], height: room[1] } : frame.value;
    const { x, y } = plateBy(of, plate.value, room, 14);
    return { left: `${x}px`, top: `${y}px` };
});
</script>

<template>
    <div
        ref="root"
        class="absolute inset-x-0 top-0 touch-none"
        :class="tool === `move` ? `cursor-default` : tool === `text` ? `cursor-text` : `cursor-crosshair`"
        :style="{ height: whole ? `${high}px` : `100%` }"
        data-test="capture-edit"
        @pointerdown="down($event)"
        @pointermove="move"
        @pointerup="up"
        @contextmenu.prevent
    >
        <canvas ref="sheet" :width="size[0]" :height="size[1]" class="absolute inset-0 size-full" />
        <div v-for="(part, nth) in dimmed" :key="nth" class="pointer-events-none absolute bg-black/45" :style="box(part)" />
        <div class="pointer-events-none absolute ring-3 ring-black/35 outline-2 outline-link" :style="box(frame)" data-test="capture-crop">
            <span
                v-for="handle in HANDLES"
                :key="handle"
                class="pointer-events-auto absolute size-3 rounded-full border-2 border-link bg-card before:absolute before:-inset-2 before:content-['']"
                :class="SPOTS[handle]"
                :data-test="`capture-handle-${handle}`"
                @pointerdown.stop="down($event, handle)"
            />
            <Transition name="capture-hangs">
                <span
                    v-if="drawnOn && sandbox"
                    class="absolute -right-5 -bottom-5 flex size-11 items-center justify-center rounded-xl bg-card p-1.5 shadow-lg outline-2 outline-link"
                    :class="{ 'right-2! bottom-2!': frame.x + frame.width > room[0] - 24 || frame.y + frame.height > room[1] - 24 }"
                    data-test="capture-goes"
                >
                    <SandboxLogo :image="sandbox.image" :name="sandbox.name" />
                </span>
            </Transition>
        </div>
        <div
            v-if="pickedBox"
            class="pointer-events-none absolute rounded-sm mix-blend-difference outline-1 outline-offset-4 outline-white outline-dashed"
            :style="box(pickedBox)"
        />
        <textarea
            v-if="typing"
            ref="field"
            :value="typing.words"
            class="field-bare absolute resize-none overflow-hidden bg-transparent p-0 font-semibold whitespace-pre outline-1 outline-offset-4 outline-link outline-dashed"
            :style="{
                left: `${typing.at.x / dense}px`,
                top: `${typing.at.y / dense}px`,
                color: colour,
                fontSize: `${FONT_SIZE}px`,
                lineHeight: LEADING,
                width: `${Math.max(3, ...typing.words.split(`\n`).map((line) => line.length + 2)) * FONT_SIZE * 0.62}px`,
                height: `${typing.words.split(`\n`).length * FONT_SIZE * LEADING}px`,
            }"
            :aria-label="t(`desktop.capture.tool.text`)"
            data-test="capture-words"
            @pointerdown.stop
            @input="typing = { at: typing.at, words: ($event.target as HTMLTextAreaElement).value }"
            @keydown="typed"
            @blur="settles"
        />
    </div>
    <div
        ref="bar"
        class="flex w-max items-center gap-0.5 rounded-xl p-1.5"
        :class="[PLATE, whole ? `fixed` : `absolute`]"
        :style="barAt"
        role="toolbar"
        :aria-label="t(`desktop.capture.edit`)"
        data-test="capture-tools"
    >
        <button
            type="button"
            :class="ui.iconButton({ size: `lg`, on: tool === `move` })"
            :aria-label="t(`desktop.capture.tool.move`)"
            :aria-pressed="tool === `move`"
            v-tooltip.top="{ title: t(`desktop.capture.tool.move`), keys: `M` }"
            data-test="capture-tool-move"
            @click="picks(`move`)"
        >
            <Icon name="pointer" />
        </button>
        <button
            v-for="one in TOOLS"
            :key="one.kind"
            type="button"
            :class="ui.iconButton({ size: `lg`, on: tool === one.kind })"
            :aria-label="t(`desktop.capture.tool.${one.kind}`)"
            :aria-pressed="tool === one.kind"
            v-tooltip.top="{ title: t(`desktop.capture.tool.${one.kind}`), keys: one.key.toUpperCase() }"
            :data-test="`capture-tool-${one.kind}`"
            @click="picks(one.kind)"
        >
            <Icon :name="ICONS[one.kind]" />
        </button>
        <span class="mx-1.5 h-5 w-px bg-line" />
        <button
            v-for="one in COLOURS"
            :key="one"
            type="button"
            class="flex size-6 cursor-pointer items-center justify-center rounded-full"
            :aria-label="t(`desktop.capture.colour.${COLOUR_NAMES[one]}`)"
            :aria-pressed="colour === one"
            v-tooltip.top="t(`desktop.capture.colour.${COLOUR_NAMES[one]}`)"
            @click="colours(one)"
        >
            <span
                class="size-4 rounded-full border border-black/20 transition-[outline-width] outline-offset-2 outline-link"
                :class="{ 'outline-2': colour === one }"
                :style="{ background: one }"
            />
        </button>
        <span class="mx-1.5 h-5 w-px bg-line" />
        <button
            type="button"
            :class="ui.iconButton({ size: `lg` })"
            :disabled="history.past.length === 0"
            :aria-label="t(`desktop.capture.undo`)"
            v-tooltip.top="{ title: t(`desktop.capture.undo`), keys: `${t(`desktop.capture.keyCtrl`)}+Z` }"
            data-test="capture-undo"
            @click="goesBack(undone)"
        >
            <Icon name="undo" />
        </button>
        <button
            type="button"
            :class="ui.iconButton({ size: `lg` })"
            :disabled="history.ahead.length === 0"
            :aria-label="t(`desktop.capture.redo`)"
            v-tooltip.top="{ title: t(`desktop.capture.redo`), keys: `${t(`desktop.capture.keyCtrl`)}+Y` }"
            data-test="capture-redo"
            @click="goesBack(redone)"
        >
            <Icon name="undo" class="-scale-x-100" />
        </button>
        <span class="mx-1.5 h-5 w-px bg-line" />
        <button
            v-if="sandbox"
            type="button"
            :class="ui.iconButton({ size: `lg`, on: drawnOn })"
            :aria-label="t(`desktop.capture.alsoTo`, { name: sandbox.name })"
            :aria-pressed="goes"
            v-tooltip.top="{ title: t(`desktop.capture.alsoTo`, { name: sandbox.name }), keys: t(`desktop.capture.keyCtrl`) }"
            data-test="capture-also"
            @click="goes = !goes"
        >
            <SandboxLogo :size="20" :image="sandbox.image" :name="sandbox.name" />
        </button>
        <button
            type="button"
            :class="ui.iconButton({ size: `lg` })"
            :aria-label="t(`ui.action.cancel`)"
            v-tooltip.top="t(`ui.action.cancel`)"
            data-test="capture-leave"
            @click="leave()"
        >
            <Icon name="times" />
        </button>
        <Button
            tier="accent"
            size="small"
            class="ml-1"
            :label="t(`desktop.capture.copy`)"
            v-tooltip.top="{ title: t(`desktop.capture.copy`), keys: keyCap(`enter`) }"
            data-test="capture-done"
            @click="presses"
        />
    </div>
</template>
