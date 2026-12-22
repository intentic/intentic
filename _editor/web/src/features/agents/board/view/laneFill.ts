import { fillClock, nextStep } from "@intentic/ui";
import { nextTick, type Ref, ref, watch } from "vue";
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
// How many of the cards drawn are measured for the height of one.
const SAMPLE = 8;
// How many cards a step may grow to where they are cheap.
const STEP_MOST = 8;
// How many a step first tries.
const FIRST_STEP = 2;
// A card and its gap (px), until one is drawn to measure.
const PITCH_PX = 104;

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
    const clock = fillClock(() => {
        const from = limit.value;
        const started = performance.now();
        const to = from + clock.stepOf(size);
        if (to >= held()) {
            finish();
        } else {
            limit.value = to;
        }
        void nextTick(() => {
            size = nextStep(to - from, performance.now() - started, STEP_MOST);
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
