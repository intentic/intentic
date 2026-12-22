import { type ComponentPublicInstance, nextTick, onBeforeUnmount, type Ref, ref, watch } from "vue";
import type { FleetLane } from "../../../../models/agent-status/agentStatus-lanes";
import { fadeIn } from "./cornerFit";
import type { LaneGroup } from "./laneGroups";

// FINISHED OPENS ON WHAT IS IN SIGHT, AND DRAWS THE REST BEHIND IT. "74 earlier" mounted 74 cards in one task: over half
// a second (a dev build, 2026-12-22) with the press unanswered, then every one of them scale-faded in at once, two
// animations a card, and the frames of the fold itself were dropped under them. What the reader sees of it is a
// screenful. So whenever the lane is handed far more cards than it has drawn (its fold, the archive's door and its next
// page, a query's matches), the press draws the first few and a spacer the height of the rest, which gives the scrollbar
// its true length from the first frame; the others mount a few at a time once the lane's motion is done, while the page
// is idle, or at once wherever the spacer itself is in sight. Only drawing is held back: the lane's cards, its counts and
// its range order (laneGroups.paneOrder) are whole throughout.

// More cards than this arriving together are filled in; fewer simply mount.
const BURST = 12;
// How many cards a step first tries, and how many of those drawn are measured for the height of one.
const FIRST_STEP = 2;
const SAMPLE = 8;
// What one step may cost the main thread (ms), and how many cards it may grow to where they are cheap.
const STEP_BUDGET_MS = 6;
const STEP_MOST = 8;
// The least a step draws while the spacer is in sight (the reader threw the scrollbar to the end): blank lane costs more
// than a long frame.
const SIGHT_STEP = 4;
// How long the rest waits for the lane's own motion (Usage left folding, the cards given back fading in: 220-240ms).
const SETTLE_MS = 260;
// The longest a busy page may hold a step back.
const IDLE_WAIT_MS = 100;
// A card and its gap (px), until one is drawn to measure.
const PITCH_PX = 104;

/** The next step's size, off what the last one cost: half when it overran, one more when it did not. */
export const nextStep = (size: number, tookMs: number): number =>
    tookMs > STEP_BUDGET_MS ? Math.max(1, Math.floor(size / 2)) : Math.min(STEP_MOST, size + 1);

export interface LaneFillHost {
    readonly board: Readonly<Ref<HTMLElement | undefined>>;
    // The lanes' groups (laneGroups.ts), of which Finished's own order is filled; its routines always draw.
    readonly lanes: { readonly groupsFor: (lane: FleetLane) => readonly Pick<LaneGroup, `key` | `shown`>[] };
    // Finished and the archive share no cards, so one never carries on from what the other had drawn.
    readonly view: Readonly<Ref<{ readonly archive: boolean }>>;
    // Scrolls a card into view once it is drawn (laneMotion).
    readonly reveal: (id: string) => Promise<void>;
}

const unitsOf = (lane: HTMLElement | null | undefined): HTMLElement[] =>
    [...(lane?.querySelectorAll<HTMLElement>(`[data-fold-unit]`) ?? [])].filter((unit) => unit.closest(`[data-routines]`) === null);

// The height one card adds to the lane, off those drawn (also right where the lane sets its cards two to a row), and how
// many cards of that height reach the foot of the window from where the first one stands.
const roomFor = (lane: HTMLElement | null | undefined): { readonly pitch: number; readonly inSight: number } => {
    const boxes = unitsOf(lane)
        .slice(0, SAMPLE)
        .map((unit) => [unit, unit.getBoundingClientRect()] as const)
        .filter(([, box]) => box.height > 0);
    const [first] = boxes;
    const countTo = (top: number, pitch: number) => ({ pitch, inSight: Math.max(1, Math.ceil((globalThis.innerHeight - top) / pitch)) });
    if (first === undefined) {
        return countTo(lane?.getBoundingClientRect().top ?? 0, PITCH_PX);
    }
    const gap = Number.parseFloat(getComputedStyle(first[0].parentElement ?? first[0]).rowGap) || 0;
    return countTo(first[1].top, (Math.max(...boxes.map(([, box]) => box.bottom)) - first[1].top + gap) / boxes.length);
};

// When the next step runs: once the lane's motion is done and the page is idle, or on the next frame wherever the spacer
// is in sight. The spacer is handed over by a function ref, as it is drawn in a loop over the lanes.
const stepClock = (step: () => void) => {
    let spacer: HTMLElement | undefined;
    let sight: IntersectionObserver | undefined;
    let settled = 0;
    let pending: (() => void) | undefined;

    const cancel = (): void => {
        pending?.();
        pending = undefined;
    };
    const run = (): void => {
        pending = undefined;
        step();
    };
    const inSight = (): boolean => spacer !== undefined && spacer.getBoundingClientRect().top < globalThis.innerHeight;
    const onIdle = (): void => {
        // Safari has none; a short timeout still lets a frame through between two steps.
        if (`requestIdleCallback` in globalThis) {
            const id = requestIdleCallback(run, { timeout: IDLE_WAIT_MS });
            pending = () => cancelIdleCallback(id);
        } else {
            const id = setTimeout(run, 16);
            pending = () => clearTimeout(id);
        }
    };
    const next = (): void => {
        cancel();
        const wait = settled - performance.now();
        if (inSight()) {
            const id = requestAnimationFrame(run);
            pending = () => cancelAnimationFrame(id);
        } else if (wait > 0) {
            const id = setTimeout(onIdle, wait);
            pending = () => clearTimeout(id);
        } else {
            onIdle();
        }
    };
    // Called on every render of the lane, with the same element while there is one.
    const attach = (el: Element | ComponentPublicInstance | null): void => {
        const now = el instanceof HTMLElement ? el : undefined;
        if (now === spacer) {
            return;
        }
        spacer = now;
        sight?.disconnect();
        if (now === undefined || typeof IntersectionObserver === `undefined`) {
            return;
        }
        // The reader scrolled into the part not drawn yet: the step waiting its turn runs on the next frame instead.
        sight ??= new IntersectionObserver((entries) => {
            if (pending !== undefined && entries.at(-1)?.isIntersecting === true) {
                next();
            }
        });
        sight.observe(now);
    };
    onBeforeUnmount(() => {
        cancel();
        sight?.disconnect();
    });
    return {
        attach,
        inSight,
        next,
        cancel,
        /** The lane starts moving now, and what is out of sight waits until it is done. */
        moving: (): void => {
            settled = performance.now() + SETTLE_MS;
        },
    };
};

export const useLaneFill = ({ board, lanes, view, reveal }: LaneFillHost) => {
    const lane = (): HTMLElement | null | undefined => board.value?.querySelector<HTMLElement>(`[data-lane="finished"]`);
    // How many of the lane's cards are drawn; unbounded at rest.
    const limit = ref(Number.POSITIVE_INFINITY);
    // Cards mounted now were folded away, not news, so they play no entrance; true through the last step's own render.
    const filling = ref(false);
    const pitch = ref(PITCH_PX);
    const held = (): number => lanes.groupsFor(`finished`).find((group) => group.key === `lane`)?.shown.length ?? 0;
    let size = FIRST_STEP;

    // The cards a step added that are in sight fade in where they stand; the rest are simply there when scrolled to.
    const showNew = (from: number): void => {
        const added = unitsOf(lane()).slice(from, limit.value);
        fadeIn(added.filter((unit) => unit.style.display !== `none` && unit.getBoundingClientRect().top < globalThis.innerHeight));
    };
    const clock = stepClock(() => {
        const from = limit.value;
        const started = performance.now();
        const to = from + (clock.inSight() ? Math.max(size, SIGHT_STEP) : size);
        if (to >= held()) {
            finish();
        } else {
            limit.value = to;
        }
        void nextTick(() => {
            size = nextStep(to - from, performance.now() - started);
            showNew(from);
            if (limit.value !== Number.POSITIVE_INFINITY) {
                clock.next();
            }
        });
    });
    const finish = (): void => {
        clock.cancel();
        limit.value = Number.POSITIVE_INFINITY;
        if (filling.value) {
            void nextTick(() => {
                filling.value = limit.value !== Number.POSITIVE_INFINITY;
            });
        }
    };

    // Before the render that would draw them, whatever handed the lane its cards.
    watch(
        [held, () => view.value.archive] as const,
        ([now, archive], [was, wasArchive]) => {
            const drawn = archive === wasArchive ? Math.min(limit.value, was) : 0;
            if (now - drawn <= BURST) {
                finish();
                return;
            }
            clock.cancel();
            const room = roomFor(lane());
            // A card landing or leaving mid-fill carries on from there; only a fresh burst waits for the lane to settle.
            if (!filling.value) {
                clock.moving();
                size = FIRST_STEP;
            }
            pitch.value = room.pitch;
            // The first draw is the press's own frame, so it holds what is in sight and nothing more.
            limit.value = Math.min(now, Math.max(drawn, room.inSight));
            filling.value = true;
            void nextTick(() => {
                showNew(drawn);
                clock.next();
            });
        },
        { flush: `pre` },
    );

    return {
        filling,
        attachSpacer: clock.attach,
        /** Scrolls a card into view, with whatever is left drawn first: it has to be there to be scrolled to. */
        reveal: (id: string): Promise<void> => {
            finish();
            return reveal(id);
        },
        /** The cards of the lane's own order to draw now. */
        drawn: <T>(cards: readonly T[]): readonly T[] => (cards.length <= limit.value ? cards : cards.slice(0, limit.value)),
        /** The height (px) the cards not drawn yet will take. */
        rest: (cards: readonly unknown[]): number => Math.max(0, cards.length - limit.value) * pitch.value,
    };
};
