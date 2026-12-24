import "@intentic/testing/dom";
import type { WorkflowRun } from "@intentic/sandbox-contract/schemas/workflows";
import { effectScope, type EffectScope, nextTick, ref } from "vue";
import type { FleetAgent } from "../../../../../models/fleet/useAgents-fleet";
import { useBoardSearch } from "../boardSearch";

// Pins what the field's keys do beyond the walk itself (foundCard.test.ts), and what the rows that are no agent's card mark
// and quote: which key presses are left alone, and nothing to mark while nothing is asked.

const agent = (id: string): FleetAgent => ({ id, title: `Title of ${id}` }) as FleetAgent;
const RUN = { runId: `r1` } as WorkflowRun;

let scope: EffectScope | undefined;
afterEach(() => {
    scope?.stop();
    scope = undefined;
});

const searchOf = (over: { mobile?: boolean; named?: string } = {}) => {
    const cards = ref([agent(`a`), agent(`b`)]);
    const needle = ref(`timer`);
    const active = ref(true);
    const opened: string[] = [];
    scope = effectScope();
    const search = scope.run(() =>
        useBoardSearch({
            filter: {
                needle,
                active,
                matchCase: ref(false),
                exact: (one) => one.id === over.named,
                snippetOf: (one) => (one.id === `b` ? { text: `the timer drifts`, speaker: `agent`, messages: 1 } : undefined),
            },
            lanes: {
                paneOrder: cards,
                hits: cards,
                matchTally: ref(`2 matches`),
                archivedHits: ref([]),
                beyondVisible: ref(false),
                foundStep: () => (active.value ? cards.value[1] : undefined),
            },
            unfolded: ref(false),
            selected: ref(undefined),
            move: () => {},
            reveal: async () => {},
            open: (one) => opened.push(one.id),
            scroller: ref(undefined),
            mobile: ref(over.mobile ?? false),
        }),
    )!;
    const press = (init: KeyboardEventInit = {}): boolean => {
        const event = new KeyboardEvent(`keydown`, { key: `Enter`, cancelable: true, ...init });
        search.onFieldStep(event, 1);
        return event.defaultPrevented;
    };
    return { search, press, opened, active };
};

it(`walks the matches on Enter, and leaves the Enter that confirms a composition alone`, () => {
    const { press, opened } = searchOf();
    expect(press({ isComposing: true })).toBe(false);
    expect(opened).toEqual([]);
    expect(press()).toBe(true);
    expect(opened).toEqual([`a`]);
});

it(`walks nothing on a phone, where a match opens over the board, but opens the card the query names`, () => {
    const plain = searchOf({ mobile: true });
    expect([plain.press(), plain.opened]).toEqual([false, []]);
    scope?.stop();

    const named = searchOf({ mobile: true, named: `b` });
    expect([named.press(), named.opened]).toEqual([true, [`b`]]);
});

it(`gives a run the step it was found in and the words to mark, and neither while nothing is asked`, async () => {
    const { search, active } = searchOf();
    expect(search.marked.value).toEqual({ query: `timer`, matchCase: false });
    expect(search.stepOf(RUN)).toEqual({ step: `Title of b`, stepMatch: { text: `the timer drifts`, speaker: `agent`, messages: 1 } });

    active.value = false;
    await nextTick();
    expect([search.marked.value.query, search.stepOf(RUN)]).toEqual([``, {}]);
});
