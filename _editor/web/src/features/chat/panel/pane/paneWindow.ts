import { useDevice } from "@intentic/ui";
import { type InjectionKey, nextTick, onScopeDispose, type Ref, ref, watch } from "vue";
import { whenIdle } from "../../../../lib/whenIdle";
import type { ChatMessage, ChatTurn } from "../../../../models/conversations/transcript/transcript";

// Mount newest rows first, then grow in idle slices to a ceiling: even offscreen mounted rows cost layout work.
// Reveal older slices near the top and trim on returning to newest. Appends widen the window unless it is full at newest,
// when oldest rows give way; prepends reveal the nearest slice. Preserve rows the reader may be viewing.
// Reset to the first-paint size on a conversation change or when rows arrive into an empty conversation.

export interface RowSizes {
    // Drawn in the frame a chat opens on.
    readonly first: number;
    // Added per idle callback, and per step of a reader's climb.
    readonly slice: number;
    // What idle growth stops at, and what a reader back at the newest is trimmed to.
    readonly most: number;
}

// A phone's frame budget is a quarter of a laptop's, and so is its window. A desk opens on what a tall pane shows twice
// over: 160 rows at once, and 80 more per step, were tasks of 60 to 100ms each between the press and a chat that answers
// it (2026-12-22).
const PHONE_ROWS: RowSizes = { first: 24, slice: 16, most: 96 };
const DESK_ROWS: RowSizes = { first: 48, slice: 48, most: 320 };
// How many panes of rows an opening chat stands on before its first frame, however little each row shows.
const PANES_FIRST = 2;

// Whether the reader is at the transcript's newest row (useStickToBottom), provided by the pane that owns the scroller
// (paneScroll.ts). Only then may rows above the window be taken down.
export const TRANSCRIPT_PARKED: InjectionKey<Readonly<Ref<boolean>>> = Symbol(`transcriptParked`);

export interface RowBudgetHost {
    readonly messages: Readonly<Ref<readonly ChatMessage[]>>;
    readonly conversationId: Readonly<Ref<string>>;
    readonly parked: Readonly<Ref<boolean>>;
    // The mark drawn above the oldest drawn row while rows above it are not drawn; absent once the window is whole.
    readonly edge: Readonly<Ref<HTMLElement | null | undefined>>;
}

// What the window becomes when the rows change within one conversation.
export const nextBudget = (
    budget: number,
    previous: readonly ChatMessage[],
    next: readonly ChatMessage[],
    sizes: RowSizes,
    parked: boolean,
): number => {
    // The chat's rows arriving at all is its opening, however many there are.
    if (previous.length === 0) {
        return sizes.first;
    }
    const arrived = next.length - previous.length;
    if (arrived <= 0) {
        return budget;
    }
    // A page above: its nearest slice now, the rest as the reader climbs.
    if (next[arrived] === previous[0]) {
        return budget + Math.min(arrived, sizes.slice);
    }
    return parked ? Math.max(budget, Math.min(budget + arrived, sizes.most)) : budget + arrived;
};

// How long a climb waits for an idle moment: a reader scrolling up keeps the page busy, and the rows above have to be
// there by the time they arrive.
const CLIMB_WAIT_MS = 150;

const scrollerOf = (edge: HTMLElement | null | undefined): HTMLElement | null => edge?.closest<HTMLElement>(`.chat-scroller`) ?? null;

// The reader stays on the rows they were reading, the same distance from the bottom. Scroll anchoring holds that by
// itself, except where it does not run: at the very top (where Chromium leaves a scroller showing what was put above it,
// which then puts the mark in view again, and again, until every row is drawn) and in a browser without it. So it is
// checked after the rows land, and put back only where it moved.
const keepPlace = (scroller: HTMLElement | null): void => {
    if (scroller === null) {
        return;
    }
    const fromBottom = scroller.scrollHeight - scroller.scrollTop;
    void nextTick(() => {
        if (Math.abs(scroller.scrollHeight - scroller.scrollTop - fromBottom) > 1) {
            scroller.scrollTop = scroller.scrollHeight - fromBottom;
        }
    });
};

// Hears the mark above the oldest drawn row come within a screen of the visible top, and leave it: rows are drawn before
// the reader reaches them. Watches until what it returns is called.
const watchTop = (edge: HTMLElement | null | undefined, near: (now: boolean) => void): (() => void) | undefined => {
    const scroller = scrollerOf(edge);
    if (edge === null || edge === undefined || scroller === null || typeof IntersectionObserver === `undefined`) {
        return undefined;
    }
    const observer = new IntersectionObserver((entries) => near(entries.at(-1)?.isIntersecting === true), {
        root: scroller,
        rootMargin: `100% 0px 0px 0px`,
    });
    observer.observe(edge);
    return () => observer.disconnect();
};

export const useRowBudget = (host: RowBudgetHost): Readonly<Ref<number>> => {
    const { mobile, coarse } = useDevice();
    const sizes = (): RowSizes => (mobile.value || coarse.value ? PHONE_ROWS : DESK_ROWS);
    const budget = ref(sizes().first);
    // The mark above the oldest drawn row is within a screen of the top.
    let nearTop = false;
    let queued = false;
    let disposed = false;

    // One step toward where the window should stand: up to its ceiling while idle, past it while the reader climbs.
    const step = (): void => {
        const total = host.messages.value.length;
        const { slice, most } = sizes();
        if (budget.value < Math.min(total, most)) {
            budget.value = Math.min(total, most, budget.value + slice);
            return;
        }
        if (nearTop && budget.value < total) {
            keepPlace(scrollerOf(host.edge.value));
            budget.value = Math.min(total, budget.value + slice);
        }
    };
    // Rows that fold to a line each can leave the first few short of the pane, and the rest would then be seen arriving. So
    // the window is widened within the same task, before anything is painted, until it stands taller than the view.
    const cover = (): void => {
        void nextTick(() => {
            const scroller = scrollerOf(host.edge.value);
            const { slice, most } = sizes();
            const ceiling = Math.min(host.messages.value.length, most);
            if (disposed || scroller === null || budget.value >= ceiling || scroller.scrollHeight >= scroller.clientHeight * PANES_FIRST) {
                return;
            }
            budget.value = Math.min(ceiling, budget.value + slice);
            cover();
        });
    };
    const owed = (): boolean => {
        const total = host.messages.value.length;
        return budget.value < Math.min(total, sizes().most) || (nearTop && budget.value < total);
    };
    const grow = (): void => {
        if (queued || disposed || !owed()) {
            return;
        }
        queued = true;
        whenIdle(
            () => {
                queued = false;
                if (disposed) {
                    return;
                }
                step();
                grow();
            },
            nearTop ? CLIMB_WAIT_MS : undefined,
        );
    };
    // Back at the newest with more drawn than the window holds: the rows above it come down, at an idle moment. Not while
    // the mark is near the top, which only a column too short to scroll has at the bottom: that one is still filling.
    let trimming = false;
    const trim = (): void => {
        const { slice, most } = sizes();
        if (trimming || disposed || !host.parked.value || nearTop || budget.value <= most + slice) {
            return;
        }
        trimming = true;
        whenIdle(() => {
            trimming = false;
            if (!disposed && host.parked.value && !nearTop) {
                budget.value = most;
            }
        });
    };

    watch(
        [host.conversationId, host.messages],
        ([id, next], [previousId, previous]) => {
            const before = id === previousId ? (previous ?? []) : [];
            budget.value = nextBudget(budget.value, before, next, sizes(), host.parked.value);
            if (before.length === 0) {
                cover();
            }
            grow();
            trim();
        },
        { immediate: true },
    );
    watch(host.parked, trim);

    watch(
        host.edge,
        (edge, _previous, onCleanup) => {
            nearTop = false;
            const stop = watchTop(edge, (near) => {
                nearTop = near;
                grow();
            });
            onCleanup(() => {
                stop?.();
                nearTop = false;
            });
        },
        { immediate: true, flush: `post` },
    );
    onScopeDispose(() => {
        disposed = true;
    });
    return budget;
};

// The turns to draw for a budget: every row among the last `budget`, each in its own turn, and the opening row of any
// turn only partly drawn, so a prompt still pins over the part of its answer on screen. A turn drawn whole is the same
// object as the one given, which keeps the list's memo and keys; a turn with no row drawn is left out, marks and all.
// `prompt` is the page's separate context when the daemon cut through an answer: one extra row, never a wider window.
export const windowTurns = (turns: readonly ChatTurn[], total: number, budget: number, prompt?: ChatMessage): readonly ChatTurn[] => {
    const withPrompt = (drawn: readonly ChatTurn[]): readonly ChatTurn[] => {
        const first = drawn[0];
        if (prompt === undefined || first === undefined) {
            return drawn;
        }
        return [{ ...first, messages: [prompt, ...first.messages] }, ...drawn.slice(1)];
    };
    const cut = total - budget;
    if (cut <= 0) {
        return withPrompt(turns);
    }
    const drawn: ChatTurn[] = [];
    let index = 0;
    for (const turn of turns) {
        const start = index;
        index += turn.messages.length;
        if (index <= cut) {
            continue;
        }
        // Only its prompt above the cut is still the whole turn, since the prompt is drawn regardless.
        drawn.push(start + 1 >= cut ? turn : { ...turn, messages: [turn.messages[0]!, ...turn.messages.slice(cut - start)] });
    }
    return withPrompt(drawn);
};
