import { fillClock, nextStep } from "@intentic/ui";
import { computed, nextTick, type Ref, ref, watch } from "vue";
import type { FleetLane } from "../../../../models/agent-status/agentStatus-lanes";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { fadeIn } from "./cardFade";
import { LANE_ORDER, type LaneGroup } from "./laneGroups";

// A LANE OPENS ON WHAT IS IN SIGHT, AND DRAWS THE REST BEHIND IT. "74 earlier" mounted 74 cards in one task: over half
// a second (a dev build, 2026-12-22) with the press unanswered, then every one of them scale-faded in at once, two
// animations a card, and the frames of the fold itself were dropped under them. What the reader sees of it is a
// screenful. So whenever a lane is handed far more cards than it has drawn (Finished's fold, the archive's door and its
// next page, a board opening on a long lane), the press draws the first few and a spacer the height of the rest, which gives the scrollbar
// its true length from the first frame; the others mount a few at a time once the lane's motion is done, while the page
// is idle, or at once wherever the spacer itself is in sight. Only drawing is held back: the lane's cards, its counts and
// its range order (laneGroups.paneOrder) are whole throughout.
//
// EVERY LETTER OF A QUERY IS ANOTHER LIST, AND SO STARTS OVER FROM WHAT IS IN SIGHT. "se" drew 79 cards for the four of
// them above the list of what the archive holds, and "sea" drew most of those again with the next word marked, so the
// letters after the first waited behind cards nobody saw (2026-12-27). Asked anything else, a lane lets go of every card
// past the foot of the window, and the next letter, which comes before the rest of the lane does, finds only a screenful
// to change. Taken back, the lane stands as it stood: the cards the reader had in sight first.

// More cards than this arriving together are filled in; fewer simply mount.
const BURST = 12;
// What a query leaves for later has to be worth a second pass.
const SLACK = 2;
// How many of the cards drawn are measured for the height of one.
const SAMPLE = 8;
// How many cards a step may grow to where they are cheap.
const STEP_MOST = 8;
// How many a step first tries.
const FIRST_STEP = 2;
// A card and its gap (px), until one is drawn to measure.
const PITCH_PX = 94;
// The least a card a query found takes with its gap (px): its title on one line, on its lane's sheet. So a lane of them is
// never drawn short.
const LEAST_PITCH_PX = 54;
// What stands over the first card of a lane: the board's header and the lane's own (px).
const HEAD_PX = 100;

/** A lane's own order, whose cards are filled in; a group under a head of its own (laneGroups.ts) always draws. */
type LaneRun = Pick<LaneGroup, `key` | `shown` | `headed`>;

export interface LaneFillHost {
    readonly lane: FleetLane;
    readonly board: Readonly<Ref<HTMLElement | undefined>>;
    readonly groups: () => readonly LaneRun[];
    // Finished and the archive share no cards, so one never carries on from what the other had drawn.
    readonly view: Readonly<Ref<{ readonly archive: boolean }>>;
    // What the board was last asked, empty at rest: a lane answering other words is another list.
    readonly words: Readonly<Ref<string>>;
    // How many cards are in sight at the most, from the top of the lane: of those a query found, or of a board's first.
    readonly room: () => number;
    // At rest every card is drawn, since what stands under the lane is fitted against all of them (cornerFit.ts).
    readonly whole: () => boolean;
}

const runOf = (groups: readonly LaneRun[]): readonly FleetAgent[] => groups.find((group) => !group.headed)?.shown ?? [];

const unitsOf = (lane: HTMLElement | null | undefined): HTMLElement[] =>
    [...(lane?.querySelectorAll<HTMLElement>(`[data-fold-unit]`) ?? [])].filter((unit) => unit.closest(`[data-lane-panel]`) === null);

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

// How many of the lane's cards stand over the foot of what is seen of it, those scrolled past included: what the reader
// has in sight, and what it takes to put them back where they are.
const downToFoot = (lane: HTMLElement | null | undefined): number => {
    const foot = Math.min(globalThis.innerHeight, lane?.getBoundingClientRect().bottom ?? 0);
    const units = unitsOf(lane);
    const under = units.findIndex((unit) => unit.getBoundingClientRect().top >= foot);
    return under === -1 ? units.length : under;
};

export const useLaneFill = ({ lane: key, board, groups, view, words, room, whole }: LaneFillHost) => {
    const lane = (): HTMLElement | null | undefined => board.value?.querySelector<HTMLElement>(`[data-lane="${key}"]`);
    // How many of the lane's cards are drawn; unbounded at rest.
    const limit = ref(Number.POSITIVE_INFINITY);
    // Cards mounted now were folded away, not news, so they play no entrance; true through the last step's own render.
    const filling = ref(false);
    const pitch = ref(PITCH_PX);
    const held = computed(() => runOf(groups()).length);
    let size = FIRST_STEP;
    // How the lane stood when a query took it over.
    let atRest: { readonly pitch: number; readonly inSight: number } | undefined;

    // The cards a step added that are in sight fade in where they stand; the rest are simply there when scrolled to.
    const showNew = (from: number): void => {
        const added = unitsOf(lane()).slice(from, limit.value);
        fadeIn(added.filter((unit) => unit.style.display !== `none` && unit.getBoundingClientRect().top < globalThis.innerHeight));
    };
    const clock = fillClock(() => {
        const from = limit.value;
        const started = performance.now();
        const to = from + clock.stepOf(size);
        const seen = clock.inSight();
        if (to >= held.value) {
            finish();
        } else {
            limit.value = to;
        }
        void nextTick(() => {
            size = nextStep(to - from, performance.now() - started, STEP_MOST);
            // Asked only where it can matter: every one of these is the lane laid out in the middle of the step.
            if (seen && words.value === ``) {
                showNew(from);
            }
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
    // Draws the first `count` cards and holds the rest back.
    const holdAt = (count: number): void => {
        clock.cancel();
        // A card landing or leaving mid-fill carries on from there; only a fresh burst waits for the lane to settle.
        if (!filling.value) {
            size = FIRST_STEP;
        }
        limit.value = count;
        filling.value = true;
    };

    // Other words, or none any more: what is in sight of the new list, and nothing of the old one past it.
    const ask = (now: number, asked: string, was: string): void => {
        if (was === ``) {
            atRest = { pitch: roomFor(lane()).pitch, inSight: downToFoot(lane()) };
        }
        const inSight = asked === `` ? (atRest?.inSight ?? room()) + 1 : room();
        if ((asked === `` && whole()) || now - inSight <= SLACK) {
            finish();
            return;
        }
        pitch.value = asked === `` ? (atRest?.pitch ?? PITCH_PX) : was === `` ? LEAST_PITCH_PX : roomFor(lane()).pitch;
        holdAt(inSight);
        // The rest waits for the typing to, a pause longer than the one between two letters.
        clock.moving();
        void nextTick(clock.next);
    };

    // Before the render that would draw them, whatever handed the lane its cards.
    watch(
        [held, () => view.value.archive, words] as const,
        ([now, archive, asked], [was, wasArchive, wasAsked]) => {
            if (asked !== wasAsked) {
                ask(now, asked, wasAsked);
                return;
            }
            // More of the answer to the same words, while the rest of it is still being drawn: it is drawn with that.
            if (asked !== `` && archive === wasArchive && limit.value < now) {
                return;
            }
            const drawn = archive === wasArchive ? Math.min(limit.value, was) : 0;
            if (now - drawn <= BURST) {
                finish();
                return;
            }
            const fits = roomFor(lane());
            // A lane with none drawn yet, a board's first, has no card to tell their height by.
            const inSight = asked === `` && unitsOf(lane()).length > 0 ? fits.inSight : room();
            if (!filling.value) {
                clock.moving();
            }
            pitch.value = fits.pitch;
            // The first draw is the press's own frame, so it holds what is in sight and nothing more.
            holdAt(Math.min(now, Math.max(drawn, inSight)));
            void nextTick(() => {
                if (asked === ``) {
                    showNew(drawn);
                }
                clock.next();
            });
        },
        { flush: `pre` },
    );

    return {
        filling,
        attachSpacer: clock.attach,
        finish,
        /** Draws the lane as far as a card about to be scrolled to; whether it is one of the lane's own. */
        cover: (id: string): boolean => {
            const at = runOf(groups()).findIndex((card) => card.id === id);
            if (at >= limit.value) {
                // With the one after it, so a reader stepping on finds the next there too.
                if (at + SLACK >= held.value) {
                    finish();
                } else {
                    limit.value = at + SLACK;
                }
            }
            return at !== -1;
        },
        /** The cards of the lane's own order to draw now. */
        drawn: <T>(cards: readonly T[]): readonly T[] => (cards.length <= limit.value ? cards : cards.slice(0, limit.value)),
        /** The height (px) the cards not drawn yet will take. */
        rest: (cards: readonly unknown[]): number => Math.max(0, cards.length - limit.value) * pitch.value,
    };
};

export type LaneFill = ReturnType<typeof useLaneFill>;

export interface LaneFillsHost extends Pick<LaneFillHost, `board` | `view` | `words`> {
    readonly groupsFor: (lane: FleetLane) => readonly LaneRun[];
    // The lanes standing over this one in its column (boardGrid.ts), and how many cards it sets side by side.
    readonly above: (lane: FleetLane) => readonly FleetLane[];
    readonly across: (lane: FleetLane) => number;
    // How many results stand in the list docked under the lanes (BeyondResults), which takes its height off theirs.
    readonly docked: () => number;
    readonly cut: () => boolean;
    // Scrolls a card into view once it is drawn (laneMotion).
    readonly reveal: (id: string) => Promise<void>;
}

// The docked list's bar and a row of it at the least, and the share of the board it takes at the most (BeyondResults).
const DOCK_BAR_PX = 33;
const DOCK_ROW_PX = 34;
const DOCK_SHARE = 0.6;

/** Every lane's own fill, and a card anywhere on the board drawn before it is scrolled to. */
export const useLaneFills = ({ groupsFor, above, across, docked, cut, reveal, ...host }: LaneFillsHost) => {
    const sizeOf = (lane: FleetLane): number => runOf(groupsFor(lane)).length;
    // How many cards of the least height the lanes' window holds one under another, off its size alone: nothing on the page
    // is asked where it stands, in the task that is about to change all of it.
    const rowsInSight = (): number => {
        const under = docked() === 0 ? 0 : Math.min(globalThis.innerHeight * DOCK_SHARE, DOCK_BAR_PX + docked() * DOCK_ROW_PX);
        return Math.max(1, Math.ceil((globalThis.innerHeight - HEAD_PX - under) / LEAST_PITCH_PX)) + 1;
    };
    // Less what the lanes above it take, of which it keeps half where the two share a column's height.
    const roomIn = (lane: FleetLane): number => {
        const rows = rowsInSight();
        const over = above(lane);
        const taken = over.reduce((sum, each) => sum + Math.min(rows, sizeOf(each)), 0);
        return Math.max(over.length === 1 ? Math.ceil(rows / 2) : 1, rows - taken) * across(lane);
    };
    const fillOf = (lane: FleetLane): LaneFill =>
        useLaneFill({ ...host, lane, groups: () => groupsFor(lane), room: () => roomIn(lane), whole: () => lane === `finished` && cut() });
    const fills = { attention: fillOf(`attention`), active: fillOf(`active`), finished: fillOf(`finished`) } satisfies Record<FleetLane, LaneFill>;
    return {
        fills,
        /** Scrolls a card into view, drawn first if it was not yet; a row riding under one is drawn with every card there is. */
        reveal: (id: string): Promise<void> => {
            if (!LANE_ORDER.some((lane) => fills[lane].cover(id))) {
                for (const lane of LANE_ORDER) {
                    fills[lane].finish();
                }
            }
            return reveal(id);
        },
    };
};
