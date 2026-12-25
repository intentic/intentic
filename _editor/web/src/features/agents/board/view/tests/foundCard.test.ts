import { effectScope, type EffectScope, nextTick, ref, shallowRef } from "vue";
import type { FleetAgent } from "../../../../../models/fleet/useAgents-fleet";
import { fleetAgent as card } from "../../../../../testing/fleetAgent";
import type { ViewEvent } from "../boardView";
import { useFoundCard } from "../foundCard";

const running: EffectScope[] = [];
afterEach(() => {
    for (const effects of running.splice(0)) {
        effects.stop();
    }
});

// A board whose filter names a card by its id typed whole, recording what it scrolled to, moved and opened.
const boardOf = (drawn: FleetAgent[], archived: FleetAgent[] = []) => {
    const needle = ref(``);
    const paneOrder = shallowRef<readonly FleetAgent[]>(drawn);
    const unfolded = ref(false);
    const selected = ref<string | undefined>(undefined);
    const archivedHits = shallowRef<readonly FleetAgent[]>(archived);
    const beyondVisible = ref(archived.length > 0);
    const revealed: string[] = [];
    const moves: ViewEvent[] = [];
    const opened: string[] = [];
    const effects = effectScope();
    running.push(effects);
    const found = effects.run(() =>
        useFoundCard({
            filter: { needle, exact: (agent) => agent.id === needle.value, apart: () => false },
            lanes: { paneOrder, hits: paneOrder, matchTally: ref(`2 matches`), archivedHits, beyondVisible },
            unfolded,
            selected,
            move: (event) => moves.push(event),
            reveal: async (id) => {
                revealed.push(id);
            },
            open: (agent) => opened.push(agent.id),
        }),
    )!;
    const type = async (text: string): Promise<void> => {
        needle.value = text;
        await nextTick();
    };
    return { found, type, revealed, moves, opened, paneOrder, unfolded, selected };
};

describe(`the card a query names by its id`, () => {
    it(`is scrolled to on every query that names it, and opened by Enter, which says it did`, async () => {
        const board = boardOf([card(`crisp-basin-z86j`), card(`swift-otter-k9m2`)]);
        await board.type(`crisp-basin-z86`);
        expect(board.found.found.value).toBeUndefined();
        await board.type(`crisp-basin-z86j`);
        expect(board.found.found.value?.id).toBe(`crisp-basin-z86j`);
        expect(board.revealed).toEqual([`crisp-basin-z86j`]);
        // Whichever way the reader steps: it is the one card asked for.
        expect([board.found.step(1), board.found.step(-1)]).toEqual([true, true]);
        expect(board.opened).toEqual([`crisp-basin-z86j`, `crisp-basin-z86j`]);
    });

    it(`is none when two cards share the id, since two sandboxes can mint the same one`, async () => {
        const board = boardOf([card(`crisp-basin-z86j`), card(`crisp-basin-z86j`, { sandboxId: `sbx-2` })]);
        await board.type(`crisp-basin-z86j`);
        expect([board.found.found.value, board.revealed]).toEqual([undefined, []]);
    });

    it(`unfolds the archive's matches for a filed card instead of scrolling to a row not yet drawn`, async () => {
        const board = boardOf([card(`swift-otter-k9m2`)], [card(`crisp-basin-z86j`, { archivedAt: 5 })]);
        await board.type(`crisp-basin-z86j`);
        expect([board.found.found.value?.id, board.moves, board.revealed]).toEqual([`crisp-basin-z86j`, [{ kind: `unfold` }], []]);
    });
});

describe(`walking the matches from the field`, () => {
    it(`opens the first match first, goes on round the end, and says which one it stands on`, async () => {
        const board = boardOf([card(`a`), card(`b`), card(`c`)]);
        // The chat on screen before anything was typed is no place to start from.
        board.selected.value = `b`;
        await board.type(`agent`);
        board.found.step(1);
        expect([board.opened, board.revealed, board.found.tally.value]).toEqual([[`a`], [`a`], `1 of 3`]);
        board.found.step(1);
        board.found.step(1);
        board.found.step(1);
        board.found.step(-1);
        expect(board.opened).toEqual([`a`, `b`, `c`, `a`, `c`]);
        // A new query starts over, from either end.
        await board.type(`agents`);
        board.found.step(-1);
        expect(board.opened.at(-1)).toBe(`c`);
    });

    it(`goes on from a match the reader clicked`, async () => {
        const board = boardOf([card(`a`), card(`b`), card(`c`)]);
        await board.type(`agent`);
        board.selected.value = `b`;
        await nextTick();
        expect(board.found.tally.value).toBe(`2 of 3`);
        board.found.step(1);
        expect(board.opened).toEqual([`c`]);
    });

    it(`goes on into the archive's matches, newest first, only while they are unfolded`, async () => {
        const board = boardOf([card(`a`)], [card(`old`, { updatedAt: 1 }), card(`newer`, { updatedAt: 2 })]);
        await board.type(`agent`);
        board.found.step(1);
        board.found.step(1);
        expect(board.opened).toEqual([`a`, `a`]);
        board.unfolded.value = true;
        board.found.step(1);
        board.found.step(1);
        expect(board.opened).toEqual([`a`, `a`, `newer`, `old`]);
    });

    it(`does nothing where nothing matched, so the field's key stays its own`, async () => {
        const board = boardOf([]);
        await board.type(`agent`);
        expect([board.found.step(1), board.opened]).toEqual([false, []]);
    });
});
