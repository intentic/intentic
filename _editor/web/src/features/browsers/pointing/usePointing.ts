import { onScopeDispose, reactive, ref, shallowRef, watch, type Ref, type ShallowRef } from "vue";
import type { ChatDraft } from "./chatHandoff";
import { cropAround, dragged, pictureAt, pictureNear, spanOf, toPage, toPicture, type Point, type Rect, type Size } from "./pointGeometry";
import { markedStill } from "./pointImage";
import { describePicks, pickLabel, type PickFacts } from "./pointNotes";
import type { Inspection } from "./viewAsks";

// POINT MODE (LiveBrowser.vue): the person shows the agent something on the live page. While it is on, hovering draws
// the box of the element under the pointer, a click picks that element, a drag picks an area, and every pick is kept
// with a note until the set goes into the chat's composer. Nothing reaches the page meanwhile: the pane stops driving
// it, and the layer over the picture takes every pointer event (PointLayer.vue). Escape leaves.
//
// The page is read over the live view's socket (viewAsks.ts): the element at a point, and a still of the part picked,
// taken as it is picked, since an agent driving the page may change it before the set is sent.

export interface PointingView {
    readonly inspect: (x: number, y: number, picture: Size) => Promise<Inspection | undefined>;
    readonly capture: (rect: Rect, picture: Size) => Promise<Blob | undefined>;
    // The picture's own size in its pixels: what pointer coordinates and every box here are in.
    readonly size: () => Size;
}

/** Where a Point session is kept when it must outlive the view pointing (features/browsers/windowSteps.ts). */
export interface PointStore {
    readonly on: Ref<boolean>;
    readonly note: Ref<string>;
    readonly picks: Ref<PointPick[]>;
}

export interface PointingOptions {
    readonly view: PointingView;
    // The element painting the picture, which a pointer event is measured against.
    readonly picture: () => HTMLElement | undefined;
    // Kept elsewhere: the session, its picks and their stills stay when this pointing's scope ends. Its own otherwise.
    readonly store?: PointStore;
}

// One thing picked: what the agent is told of it, its box on the picture (outlined there and on its image), the part of
// the picture its still covers, the still, and the person's note.
export interface PointPick {
    readonly id: number;
    readonly facts: PickFacts;
    readonly box: Rect;
    readonly crop: Rect;
    readonly still: Blob | undefined;
    // The still as an object URL for the tray's thumbnail; revoked with the pick.
    readonly thumb: string | undefined;
    note: string;
}

export interface Pointing {
    readonly on: Ref<boolean>;
    // The element under the pointer, its box on the picture and its short name; undefined off the page or while dragging.
    readonly hover: ShallowRef<{ readonly box: Rect; readonly label: string } | undefined>;
    // The area a drag is spanning, on the picture.
    readonly drag: ShallowRef<Rect | undefined>;
    readonly picks: Ref<PointPick[]>;
    // The note for the whole set, which leads the message.
    readonly note: Ref<string>;
    // A pick is being read off the page.
    readonly picking: Ref<boolean>;
    // The last pick found nothing to read (no element there, or a sandbox that does not answer).
    readonly missed: Ref<boolean>;
    readonly start: () => void;
    readonly stop: () => void;
    readonly remove: (id: number) => void;
    // Every pick and the note dropped, and Point mode off: the window it was for is gone.
    readonly reset: () => void;
    readonly down: (event: PointerEvent) => void;
    readonly move: (event: PointerEvent) => void;
    readonly up: (event: PointerEvent) => void;
    readonly leave: () => void;
    // The set as the composer takes it: the text, and each pick's still marked and numbered. Clears the set.
    readonly take: () => Promise<ChatDraft>;
}

// The hover's reading is asked at most this often, and never twice at once: the newest point wins.
const HOVER_MS = 70;
// A drag smaller than this, in picture px, is a click that slipped.
const AREA_MIN = 4;

type Hover = { readonly box: Rect; readonly label: string } | undefined;

// The element under the pointer, read at most every HOVER_MS and never twice at once, the newest point winning; a
// reading that lands after the hover it was for is gone (`forget`) is dropped.
const hoverProbe = (view: PointingView, on: Ref<boolean>) => {
    const hover = shallowRef<Hover>();
    let epoch = 0;
    let probing = false;
    let queued: Point | undefined;
    let probedAt = 0;
    const show = (found: Inspection | undefined): void => {
        const box = found?.element === undefined ? undefined : toPicture(found.element.bounds, found.viewport, view.size());
        hover.value =
            found?.element === undefined || box === undefined
                ? undefined
                : { box, label: pickLabel({ kind: `element`, element: found.element, url: ``, title: ``, viewport: found.viewport, note: `` }) };
    };
    const read = async (): Promise<void> => {
        const asked = queued;
        const from = epoch;
        queued = undefined;
        probedAt = Date.now();
        const found = asked === undefined ? undefined : await view.inspect(asked.x, asked.y, view.size());
        probing = false;
        if (from === epoch && on.value && found !== undefined) {
            show(found);
        }
        if (queued !== undefined) {
            probe(queued);
        }
    };
    const probe = (point: Point): void => {
        queued = point;
        if (!probing) {
            probing = true;
            setTimeout(() => void read(), Math.max(0, probedAt + HOVER_MS - Date.now()));
        }
    };
    const forget = (): void => {
        epoch += 1;
        queued = undefined;
        hover.value = undefined;
    };
    return { hover, probe, forget };
};

// The picks, each read off the page and its still taken as it is made; `drop` lets go of their thumbnails.
const pickKeeper = (view: PointingView, kept: Ref<PointPick[]> | undefined) => {
    const picks = kept ?? ref<PointPick[]>([]);
    const picking = ref(false);
    const missed = ref(false);
    const keep = (facts: PickFacts, box: Rect, crop: Rect, still: Blob | undefined): void => {
        // Numbered on from the set's own, which another view of the same window may have begun.
        const id = Math.max(0, ...picks.value.map((pick) => pick.id)) + 1;
        picks.value = [...picks.value, reactive({ id, facts, box, crop, still, thumb: still === undefined ? undefined : URL.createObjectURL(still), note: `` })];
    };
    const element = async (point: Point): Promise<void> => {
        const size = view.size();
        const found = await view.inspect(point.x, point.y, size);
        const box = found?.element === undefined ? undefined : toPicture(found.element.bounds, found.viewport, size);
        if (found?.element === undefined || box === undefined) {
            missed.value = true;
            return;
        }
        const crop = cropAround(box, size);
        keep({ kind: `element`, url: found.url, title: found.title, viewport: found.viewport, element: found.element, note: `` }, box, crop, await view.capture(crop, size));
    };
    const area = async (rect: Rect): Promise<void> => {
        const size = view.size();
        // The page's address and viewport, read at the area's middle.
        const found = await view.inspect(rect.x + rect.width / 2, rect.y + rect.height / 2, size);
        const still = await view.capture(rect, size);
        const viewport = found?.viewport ?? size;
        keep({ kind: `region`, url: found?.url ?? ``, title: found?.title ?? ``, viewport, rect: toPage(rect, size, viewport), note: `` }, rect, rect, still);
    };
    const pick = (run: () => Promise<void>): void => {
        picking.value = true;
        missed.value = false;
        void run().finally(() => {
            picking.value = false;
        });
    };
    const drop = (list: readonly PointPick[]): void => {
        for (const gone of list) {
            if (gone.thumb !== undefined) {
                URL.revokeObjectURL(gone.thumb);
            }
        }
    };
    // Picks kept elsewhere outlive this scope, their thumbnails with them.
    if (kept === undefined) {
        onScopeDispose(() => drop(picks.value));
    }
    return {
        picks,
        picking,
        missed,
        element: (point: Point) => pick(() => element(point)),
        area: (rect: Rect) => pick(() => area(rect)),
        remove: (id: number): void => {
            drop(picks.value.filter((listed) => listed.id === id));
            picks.value = picks.value.filter((listed) => listed.id !== id);
        },
        clear: (): void => {
            drop(picks.value);
            picks.value = [];
        },
    };
};

// Escape in one of the tray's fields gives the keyboard back first; anywhere else it ends Point mode, and goes no
// further (no panel closes behind it, no page hears it). Listened for only while Point mode is on.
const escapeLeaves = (on: Ref<boolean>, stop: () => void): void => {
    const onKey = (event: KeyboardEvent): void => {
        if (event.key !== `Escape` || event.isComposing) {
            return;
        }
        const target = event.target;
        if ((target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) && target.closest(`[data-point-tray]`) !== null) {
            target.blur();
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        stop();
    };
    // At once too: a session kept elsewhere may be on before this view came (windowSteps.ts).
    watch(on, (now) => (now ? window.addEventListener(`keydown`, onKey, true) : window.removeEventListener(`keydown`, onKey, true)), { immediate: true });
    onScopeDispose(() => window.removeEventListener(`keydown`, onKey, true));
};

// The set as the composer takes it: each pick's still marked and numbered as its lines are, and the text.
const draftOf = async (picks: readonly PointPick[], note: string): Promise<ChatDraft> => {
    const marked = await Promise.all(
        picks.map((kept, index) => (kept.still === undefined ? undefined : markedStill(kept.still, index + 1, kept.crop, kept.facts.kind === `element` ? kept.box : undefined))),
    );
    const files = marked.filter((file): file is File => file !== undefined);
    const text = describePicks(
        picks.map((kept) => ({ ...kept.facts, note: kept.note })),
        note,
        files.map((file) => file.name),
    );
    return { text, files };
};

export const usePointing = (options: PointingOptions): Pointing => {
    const { view, store } = options;
    const on = store?.on ?? ref(false);
    const drag = shallowRef<Rect | undefined>();
    const note = store?.note ?? ref(``);
    const { hover, probe, forget } = hoverProbe(view, on);
    const kept = pickKeeper(view, store?.picks);
    let press: { readonly clientX: number; readonly clientY: number; readonly at: Point } | undefined;

    const at = (event: PointerEvent, held = false): Point | undefined => {
        const element = options.picture();
        return element === undefined ? undefined : (held ? pictureNear : pictureAt)(event, element.getBoundingClientRect(), view.size());
    };
    const stop = (): void => {
        on.value = false;
        press = undefined;
        drag.value = undefined;
        kept.missed.value = false;
        forget();
    };
    escapeLeaves(on, stop);

    return {
        on,
        hover,
        drag,
        picks: kept.picks,
        note,
        picking: kept.picking,
        missed: kept.missed,
        start: () => {
            on.value = true;
        },
        stop,
        remove: kept.remove,
        reset: () => {
            stop();
            kept.clear();
            note.value = ``;
        },
        down: (event) => {
            const point = event.button === 0 ? at(event) : undefined;
            press = point === undefined ? undefined : { clientX: event.clientX, clientY: event.clientY, at: point };
        },
        move: (event) => {
            if (press !== undefined && (drag.value !== undefined || dragged(press, event))) {
                const corner = at(event, true);
                forget();
                drag.value = corner === undefined ? drag.value : spanOf(press.at, corner);
                return;
            }
            const point = press === undefined ? at(event) : undefined;
            if (point === undefined) {
                forget();
            } else {
                probe(point);
            }
        },
        up: () => {
            const pressed = press;
            const area = drag.value;
            press = undefined;
            drag.value = undefined;
            if (pressed !== undefined && area === undefined) {
                kept.element(pressed.at);
            } else if (area !== undefined && area.width >= AREA_MIN && area.height >= AREA_MIN) {
                kept.area(area);
            }
        },
        leave: () => {
            if (press === undefined) {
                forget();
            }
        },
        take: async () => {
            const draft = await draftOf(kept.picks.value, note.value);
            kept.clear();
            note.value = ``;
            return draft;
        },
    };
};
