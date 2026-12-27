import "@intentic/testing/dom";
import { effectScope, type EffectScope, ref } from "vue";
import type { FleetAgent } from "../../../../../models/fleet/useAgents-fleet";
import { useBoardSearch } from "../boardSearch";

const agent = (id: string): FleetAgent => ({ id, title: `Title of ${id}` }) as FleetAgent;

let scope: EffectScope | undefined;
afterEach(() => {
    scope?.stop();
    scope = undefined;
});

const searchOf = (over: { mobile?: boolean; named?: string } = {}) => {
    const cards = ref([agent(`a`), agent(`b`)]);
    const opened: string[] = [];
    scope = effectScope();
    const search = scope.run(() =>
        useBoardSearch({
            filter: {
                needle: ref(`timer`),
                active: ref(true),
                matchCase: ref(false),
                exact: (one) => one.id === over.named,
                apart: () => false,
                snippetOf: () => undefined,
                catchUp: () => {},
            },
            lanes: {
                paneOrder: cards,
                hits: cards,
                matchTally: ref(`2 matches`),
                archivedHits: ref([]),
                beyondVisible: ref(false),
                foundStep: () => undefined,
            },
            unfolded: ref(false),
            selected: ref(undefined),
            move: () => {},
            reveal: async () => {},
            open: (one) => opened.push(one.id),
            scrollers: () => [],
            mobile: ref(over.mobile ?? false),
        }),
    )!;
    const press = (init: KeyboardEventInit = {}): boolean => {
        const event = new KeyboardEvent(`keydown`, { key: `Enter`, cancelable: true, ...init });
        search.onFieldStep(event, 1);
        return event.defaultPrevented;
    };
    return { press, opened };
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
