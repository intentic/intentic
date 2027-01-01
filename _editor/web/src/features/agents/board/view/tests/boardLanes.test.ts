import "@intentic/testing/dom";
import type { AutomationApproval } from "@intentic/sandbox-contract/schemas/automations";
import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import type { WorkflowRun } from "@intentic/sandbox-contract/schemas/workflows";
import { type EffectScope, effectScope, ref, shallowRef } from "vue";
import { NO_ATTENTION } from "../../../../../models/agent-status/agentStatus-lanes";
import { type FleetAgent, laneGroups } from "../../../../../models/fleet/useAgents-fleet";
import type { DropTarget } from "../../laneDrop";
import { useBoardLanes } from "../boardLanes";
import { ARCHIVE_PAGE, type BoardView, VIEW_START } from "../boardView";
import { foldChildren } from "../../../../../models/fleet/board/childFold";
import { fleetAgent as card, idsOf as ids } from "../../../../../testing/fleetAgent";

// Newest first, as Finished sorts them: f0 is the most recent.
const finished = (count: number): FleetAgent[] => Array.from({ length: count }, (_unused, at) => card(`f${at}`, { updatedAt: 10_000 - at }));
const run = (runId: string, over: Partial<WorkflowRun> = {}): WorkflowRun =>
    ({
        runId,
        workflow: { id: `wf`, name: `Review ${runId}`, steps: [], maxParallel: 1 },
        state: `done`,
        startedAt: 1,
        steps: [],
        ...over,
    }) as WorkflowRun;
const runIds = (runs: readonly WorkflowRun[]): string[] => runs.map((entry) => entry.runId);

const running: EffectScope[] = [];
afterEach(() => {
    for (const effects of running.splice(0)) {
        effects.stop();
    }
});

// A board over plain refs: the scope's output (its children folded under their cards, as boardScope folds them), a
// filter matching titles and naming a card by its id typed whole, a drag, the store's archive and the ring.
const boardOf = (
    fleet: FleetAgent[],
    over: { runs?: WorkflowRun[]; archivedRuns?: WorkflowRun[]; archived?: FleetAgent[]; held?: AutomationApproval[]; kept?: FleetAgent[]; asking?: number } = {},
) => {
    const view = shallowRef<BoardView>(VIEW_START);
    const folded = foldChildren(laneGroups(fleet));
    const boardLanes = shallowRef(folded.lanes);
    const runs = [...(over.runs ?? []), ...(over.archivedRuns ?? [])];
    const scope = {
        scopedFleet: shallowRef(over.kept ?? fleet),
        boardLanes,
        boardChildren: shallowRef(folded.children),
        boardHosts: shallowRef(folded.hosts),
        boardCalls: shallowRef(folded.calls),
        boardFamilies: shallowRef(folded.families),
        boardRunRows: shallowRef(over.runs ?? []),
        archivedRunRows: shallowRef(over.archivedRuns ?? []),
        ledgerRunIds: shallowRef<ReadonlySet<string>>(new Set(runIds(runs))),
        scopedHeld: shallowRef(over.held ?? []),
    };
    const needle = ref(``);
    const active = ref(false);
    const partial = ref(false);
    const filter = {
        active,
        needle,
        matchCase: ref(false),
        matches: (agent: FleetAgent): boolean => !active.value || (agent.title ?? ``).includes(needle.value) || agent.id === needle.value,
        exact: (agent: FleetAgent): boolean => active.value && agent.id === needle.value,
        titled: (agent: FleetAgent): boolean => active.value && (agent.title ?? ``).startsWith(needle.value),
        mentions: (agent: FleetAgent): boolean => active.value && !(agent.title ?? ``).endsWith(`apart`),
        apart: (agent: FleetAgent): boolean => active.value && (agent.title ?? ``).endsWith(`apart`),
        archivedMatches: shallowRef<readonly FleetAgent[]>([]),
        sessionMatches: shallowRef<readonly unknown[]>([]),
        partial,
    };
    const drag = {
        dragging: ref(false),
        over: ref<DropTarget | undefined>(undefined),
        accepts: (target: DropTarget): boolean => target === `finished`,
    };
    const agents = {
        fleet: shallowRef(fleet),
        lanes: shallowRef(laneGroups(fleet)),
        archived: shallowRef(over.archived ?? []),
        heldWakes: shallowRef(over.held ?? []),
    };
    const selected = ref<string | undefined>(undefined);
    // Nothing ran in-process here: the trays those join are childFold.test.ts's.
    const roster = { rowsOf: (): readonly SubagentSession[] => [] };
    const effects = effectScope();
    running.push(effects);
    const lanes = effects.run(() => useBoardLanes({ view, scope, filter, drag, agents, roster, selected, asking: ref(over.asking ?? 0) }))!;
    const filterBy = (text: string): void => {
        needle.value = text;
        active.value = true;
    };
    return { lanes, view, scope, filter, drag, selected, filterBy };
};

describe(`Finished's window`, () => {
    it(`draws the newest seven and folds the rest, but never the card wearing the ring`, () => {
        const { lanes, selected } = boardOf(finished(9));
        expect(ids(lanes.cardsFor(`finished`))).toEqual([`f0`, `f1`, `f2`, `f3`, `f4`, `f5`, `f6`]);
        expect(lanes.hiddenFinished.value).toBe(2);
        selected.value = `f8`;
        expect(ids(lanes.cardsFor(`finished`))).toEqual([`f0`, `f1`, `f2`, `f3`, `f4`, `f5`, `f6`, `f8`]);
        expect(lanes.hiddenFinished.value).toBe(1);
    });

    it(`lifts for the lane's own expand and for a filter, since a result set must not hide its own matches`, () => {
        const { lanes, view, filterBy } = boardOf(finished(8));
        view.value = { ...VIEW_START, all: true };
        expect(lanes.cardsFor(`finished`)).toHaveLength(8);
        view.value = VIEW_START;
        filterBy(`agent f`);
        expect(lanes.cardsFor(`finished`)).toHaveLength(8);
        expect(ids(lanes.hits.value)).toHaveLength(8);
    });

    it(`leads with the card a query names by its id, then the ones titled with its words, then those that mention them`, () => {
        const { lanes, filterBy } = boardOf([
            card(`says`, { title: `the wallet, and f5`, updatedAt: 20_000 }),
            card(`about`, { title: `f5 wallet`, updatedAt: 2 }),
            ...finished(8),
        ]);
        filterBy(`f5`);
        expect(ids(lanes.cardsFor(`finished`))).toEqual([`f5`, `about`, `says`]);
    });

    it(`caps the lane's runs with its cards, and counts the ones it capped in the tail row`, () => {
        const runs = Array.from({ length: 8 }, (_unused, at) => run(`r${at}`));
        const { lanes } = boardOf(finished(6), { runs });
        expect(runIds(lanes.runsFor(`finished`))).toEqual([`r0`, `r1`, `r2`, `r3`, `r4`, `r5`, `r6`]);
        expect(lanes.hiddenFinished.value).toBe(1);
    });
});

describe(`runs in their lanes`, () => {
    it(`puts a running run in Active, a failed one or one whose step waits on the reader in Attention`, () => {
        const waiting = card(`step`, {
            attention: { ...NO_ATTENTION, question: true },
            workflow: { runId: `asks`, name: `x`, step: `s`, index: 0, total: 1 },
        });
        const { lanes } = boardOf([waiting], {
            runs: [run(`live`, { state: `running` }), run(`broke`, { state: `failed` }), run(`asks`, { state: `running` })],
        });
        expect(runIds(lanes.runsFor(`active`))).toEqual([`live`]);
        expect(runIds(lanes.runsFor(`attention`))).toEqual([`broke`, `asks`]);
        expect(lanes.needingYou.value).toEqual(new Set([`asks`]));
    });

    it(`keeps a run under a query one of its steps answers, and names that step`, () => {
        const step = card(`s1`, { title: `write the parser`, workflow: { runId: `r1`, name: `x`, step: `s`, index: 0, total: 1 } });
        const { lanes, filterBy } = boardOf([step], { runs: [run(`r1`), run(`dropped`)] });
        filterBy(`parser`);
        expect([runIds(lanes.runsFor(`finished`)), lanes.foundStep(run(`r1`))?.id]).toEqual([[`r1`], `s1`]);
    });
});

describe(`the archive in Finished's place`, () => {
    const pile = Array.from({ length: 70 }, (_unused, at) =>
        card(`old${at}`, { archivedAt: 20_000 - at, title: at % 2 === 0 ? `even ${at}` : `odd ${at}` }),
    );

    it(`draws one page of its cards and its runs alone, the other lanes empty of runs`, () => {
        const { lanes, view } = boardOf([card(`live`)], {
            archived: pile,
            runs: [run(`now`, { state: `running` })],
            archivedRuns: [run(`filed`, { archivedAt: 3 })],
        });
        view.value = { ...VIEW_START, archive: true };
        expect(ids(lanes.cardsFor(`finished`))).toEqual(ids(pile.slice(0, ARCHIVE_PAGE)));
        expect(runIds(lanes.runsFor(`finished`))).toEqual([`filed`]);
        expect(lanes.runsFor(`active`)).toEqual([]);
        expect(lanes.archiveHidden.value).toBe(40);
        expect(lanes.archiveSize.value).toBe(71);
    });

    it(`filters the whole pile before paging it, and counts the matches rather than the page`, () => {
        const { lanes, view, filterBy } = boardOf(finished(2), { archived: pile });
        view.value = { ...VIEW_START, archive: true };
        filterBy(`even`);
        expect(lanes.cardsFor(`finished`)).toHaveLength(ARCHIVE_PAGE);
        expect(lanes.archiveHidden.value).toBe(5);
        expect(lanes.hits.value).toHaveLength(35);
    });

    it(`files a run's steps with their run: one row in the archive, not one per step`, () => {
        const steps = [`s1`, `s2`].map((id) => card(id, { archivedAt: 9, workflow: { runId: `filed`, name: `x`, step: id, index: 0, total: 2 } }));
        const { lanes } = boardOf([], { archived: [...steps, card(`loose`, { archivedAt: 8 })], archivedRuns: [run(`filed`, { archivedAt: 9 })] });
        expect(ids(lanes.archivedCards.value)).toEqual([`loose`]);
        expect(lanes.archiveSize.value).toBe(2);
    });
});

describe(`what the board says it holds`, () => {
    it(`is a first run only until something but an untouched draft was ever on the board or in the archive`, () => {
        const first = (...board: Parameters<typeof boardOf>): boolean => boardOf(...board).lanes.first.value;
        expect([first([]), first([card(`d`, { status: `draft` })])]).toEqual([true, true]);
        expect([
            first([card(`a`)]),
            first([], { held: [{ id: `w1`, automationId: `nightly`, createdAt: 1 }] }),
            first([], { archived: [card(`old`, { archivedAt: 5 })] }),
        ]).toEqual([false, false, false]);
    });

    // "Mine" with nothing of the reader's own greeted a busy sandbox as new, and hid the switch back to Everyone with it.
    it(`is no first run for a scope that keeps nothing of a board that has something`, () => {
        const emptied = (...board: Parameters<typeof boardOf>): boolean => {
            const { lanes, scope } = boardOf(...board);
            scope.boardLanes.value = laneGroups([]);
            scope.boardRunRows.value = [];
            scope.scopedHeld.value = [];
            return lanes.first.value;
        };
        expect([
            emptied([card(`theirs`)]),
            emptied([], { runs: [run(`r1`)] }),
            emptied([], { held: [{ id: `w1`, automationId: `nightly`, createdAt: 1 }] }),
            emptied([card(`d`, { status: `draft` })]),
        ]).toEqual([false, false, false, true]);
    });

    it(`draws drafts under Attention, but keeps a first run's in Active, in its slot's place`, () => {
        const drawn = (...others: FleetAgent[]): string[][] => {
            const { lanes } = boardOf([card(`d`, { status: `draft` }), ...others]);
            return [ids(lanes.cardsFor(`attention`)), ids(lanes.cardsFor(`active`))];
        };
        expect(drawn(card(`a`))).toEqual([[`d`], []]);
        expect(drawn()).toEqual([[], [`d`]]);
    });

    it(`says nothing matched only once the daemon's half of the answer is in`, () => {
        const { lanes, filter, filterBy } = boardOf(finished(3));
        filter.partial.value = true;
        filterBy(`nothing like it`);
        expect(lanes.noMatches.value).toBe(false);
        filter.partial.value = false;
        expect(lanes.noMatches.value).toBe(true);
    });

    it(`goes on saying so while more is typed onto the words nothing holds, and not for other ones`, () => {
        const { lanes, filter, filterBy } = boardOf(finished(3));
        filterBy(`zzz`);
        expect([lanes.noMatches.value, lanes.answered.value]).toEqual([true, true]);
        // The field is a letter ahead of the board, then the board of the daemon.
        filter.partial.value = true;
        expect(lanes.noMatches.value).toBe(true);
        filterBy(`zzza`);
        expect(lanes.noMatches.value).toBe(true);
        filterBy(`zzzab`);
        expect(lanes.noMatches.value).toBe(true);
        filterBy(`webhook`);
        expect([lanes.noMatches.value, lanes.answered.value]).toEqual([false, true]);
        filter.active.value = false;
        expect(lanes.answered.value).toBe(false);
    });

    it(`gives the lanes' place to what is off the board once nothing on it matches, and keeps it there while more is typed`, () => {
        const { lanes, filter, filterBy } = boardOf(finished(3));
        filter.sessionMatches.value = [{ id: `s1` }];
        filter.partial.value = true;
        filterBy(`webhook`);
        expect(lanes.beyondOnly.value).toBe(false);
        filter.partial.value = false;
        expect(lanes.beyondOnly.value).toBe(true);
        filter.partial.value = true;
        filterBy(`webhook contract`);
        expect(lanes.beyondOnly.value).toBe(true);
        filterBy(`agent f`);
        expect(lanes.beyondOnly.value).toBe(false);
    });

    it(`narrows the held wakes with the cards, by what they are called and what fired them`, () => {
        const wake = (id: string, over: Partial<AutomationApproval>): AutomationApproval => ({ id, automationId: `nightly`, createdAt: 1, ...over });
        const { lanes, filterBy } = boardOf([card(`a`)], {
            held: [wake(`w1`, { title: `Answer the Checkout form` }), wake(`w2`, { payload: `first line\nabout checkout` }), wake(`w3`, {})],
        });
        filterBy(`checkout`);
        expect(ids(lanes.held.value)).toEqual([`w1`, `w2`]);
        expect([lanes.keptIn(`attention`), lanes.keptIn(`finished`)]).toEqual([2, 0]);
    });

    it(`counts an ask that is no chat's among a query's matches, so finding only that is not finding nothing`, () => {
        const { lanes, view, filterBy } = boardOf([card(`a`)], { asking: 1 });
        filterBy(`refund`);
        expect([lanes.keptIn(`attention`), lanes.noMatches.value]).toEqual([1, false]);
        view.value = { ...VIEW_START, archive: true };
        expect(lanes.keptIn(`attention`)).toBe(0);
    });

    it(`counts what a query found off the board, leaving out a filed run's steps, and hides it while the archive is open`, () => {
        const { lanes, filter, view, filterBy } = boardOf([card(`a`)], { archivedRuns: [run(`filed`, { archivedAt: 1 })] });
        filterBy(`agent`);
        const step = card(`step`, { archivedAt: 1, workflow: { runId: `filed`, name: `x`, step: `s`, index: 0, total: 1 } });
        filter.archivedMatches.value = [card(`old`, { archivedAt: 1 }), step];
        filter.sessionMatches.value = [{ id: `s1` }, { id: `s2` }];
        expect(ids(lanes.archivedHits.value)).toEqual([`old`]);
        expect(lanes.beyondVisible.value).toBe(true);
        expect(lanes.noMatches.value).toBe(false);

        view.value = { ...VIEW_START, archive: true };
        expect(lanes.beyondVisible.value).toBe(false);
    });
});

describe(`children riding under their parent`, () => {
    const parent = card(`p`, { status: `running`, startedAt: 1, title: `orchestrate the release` });
    const helper = (id: string, over: Partial<FleetAgent> = {}): FleetAgent => card(id, { startedBy: `agent:p`, title: `helper ${id}`, ...over });

    it(`draws them under their parent's card rather than as cards of their own`, () => {
        const { lanes } = boardOf([parent, helper(`h1`, { status: `running`, startedAt: 2 }), helper(`h2`)]);
        expect([ids(lanes.cardsFor(`active`)), lanes.cardsFor(`finished`)]).toEqual([[`p`], []]);
        expect(ids(lanes.childrenOf(parent))).toEqual([`h1`, `h2`]);
        expect(lanes.cardOf(helper(`h2`)).id).toBe(`p`);
    });

    // The tab rings and the phone buzzes when a review the reader opened ends (contract board/endings.ts), and its only
    // place on the board is a row in this card's tray.
    it(`says a review the reader opened has ended until they read it, and nothing of a subagent's ending`, () => {
        const review = helper(`r1`, { title: `Review of the release`, unread: true, fresh: { of: `p`, kind: `review`, at: 1 } });
        const wordOver = (...children: FleetAgent[]) => boardOf([parent, ...children]).lanes.callOf(parent);
        expect(wordOver(helper(`h1`, { unread: true }), review)).toMatchObject({ label: `New`, loud: false, news: true, hint: { rows: [{ label: `New`, value: `Review of the release` }] } });
        expect(wordOver(helper(`h1`, { unread: true }))).toBeUndefined();
        expect(wordOver({ ...review, unread: false })).toBeUndefined();
        expect(wordOver({ ...review, status: `running` })).toBeUndefined();
        // What asks something of the reader is said first.
        expect(wordOver(review, helper(`h2`, { status: `awaiting`, attention: { ...NO_ATTENTION, permission: true } }))?.news).toBeUndefined();
    });

    // 2026-12-28: a review's "Updated" outlived every press on the card wearing it, until the review itself was opened.
    it(`lets go of a review's word once its card is opened, and keeps the review's own row marked until it is read`, () => {
        const review = helper(`r1`, { unread: true, answeredAt: 5_000, fresh: { of: `p`, kind: `review`, at: 1 } });
        const under = (openedAt: number, ...children: FleetAgent[]) => {
            const card = { ...parent, seenAt: openedAt };
            const { lanes } = boardOf([card, ...children, helper(`h1`), helper(`h2`)]);
            return { word: lanes.callOf(card)?.label, unfolded: ids(lanes.trayFor(card)?.tail ?? []) };
        };
        expect(under(4_000, review)).toEqual({ word: `New`, unfolded: [`r1`] });
        expect(under(6_000, review)).toEqual({ word: undefined, unfolded: [`r1`] });
        expect(under(6_000, { ...review, unread: false })).toEqual({ word: undefined, unfolded: [] });
        // The next one to end after that is news again, and it alone is what the word stands for.
        expect(under(6_000, review, { ...review, id: `r2`, answeredAt: 7_000 })).toEqual({ word: `New`, unfolded: [`r1`, `r2`] });
        // Its turn answered before the card was opened, but it was still putting its work away: told only once that was over.
        const told = { ...review, hears: { asks: true, finished: true }, news: { id: `finished-5000`, kind: `finished` as const, at: 6_500 } };
        expect(under(6_000, told).word).toBe(`New`);
    });

    it(`keeps a parent under a query one of its children answered, counting and ranking direct parent hits ahead of kin`, () => {
        const { lanes, filterBy } = boardOf([parent, helper(`h1`, { title: `port the parser` }), helper(`h2`), card(`else`)]);
        filterBy(`parser`);
        expect(ids(lanes.cardsFor(`active`))).toEqual([`p`]);
        expect(ids(lanes.cardsFor(`finished`))).toEqual([]);
        expect(ids(lanes.trayFor(parent)?.tail ?? [])).toEqual([`h1`]);
        // The card itself is counted and walked to once; selecting it opens its tray onto the matching child.
        expect([lanes.foundAs(parent), ids(lanes.hits.value), lanes.keptIn(`active`)]).toEqual([`kin`, [`p`], 1]);
        filterBy(`release`);
        expect([lanes.foundAs(parent), ids(lanes.hits.value)]).toEqual([`hit`, [`p`]]);

        const ranked = boardOf([
            card(`kin-parent`, { status: `running`, startedAt: 10, title: `weekly cleanup` }),
            card(`kin-child`, { startedBy: `agent:kin-parent`, title: `parser cleanup` }),
            card(`direct-parent`, { status: `running`, startedAt: 1, title: `parser refactor` }),
            card(`direct-mention`, { status: `running`, startedAt: 5, title: `backend parser` }),
        ]);
        ranked.filterBy(`parser`);
        expect(ids(ranked.lanes.cardsFor(`active`))).toEqual([`direct-parent`, `direct-mention`, `kin-parent`]);
    });

    it(`collapses archived subagents under their archived parent in beyond hits unless named whole by id`, () => {
        const filedParent = card(`ap`, { archivedAt: 10, title: `ship the release` });
        const filedKids = [1, 2].map((n) => card(`ac${n}`, { archivedAt: 9 - n, startedBy: `agent:ap`, title: `parser slice ${n}` }));
        const { lanes, filter, filterBy } = boardOf([], { archived: [filedParent, ...filedKids] });
        filterBy(`parser`);
        filter.archivedMatches.value = [filedParent, ...filedKids];
        expect(ids(lanes.archivedHits.value)).toEqual([`ap`]);
        expect(lanes.beyondCount.value).toBe(1);

        filterBy(`ac2`);
        filter.archivedMatches.value = [filedKids[1]!];
        expect(ids(lanes.archivedHits.value)).toEqual([`ac2`]);
    });

    it(`leads its lane with the card a child named by its id rides under, and the archive's matches with a filed one named`, () => {
        const { lanes, view, filterBy } = boardOf([card(`first`, { status: `running`, startedAt: 2, title: `h1 notes` }), parent, helper(`h1`)], {
            archived: [card(`a0`, { archivedAt: 9, title: `about h1x` }), card(`h1x`, { archivedAt: 8 })],
        });
        expect(ids(lanes.cardsFor(`active`))).toEqual([`first`, `p`]);
        filterBy(`h1`);
        expect(ids(lanes.cardsFor(`active`))).toEqual([`p`, `first`]);
        view.value = { ...VIEW_START, archive: true };
        filterBy(`h1x`);
        expect(ids(lanes.cardsFor(`finished`))).toEqual([`h1x`, `a0`]);
    });

    it(`keeps the card a ringed child rides under in Finished's window`, () => {
        const done = card(`p`, { updatedAt: 1 });
        const { lanes, selected } = boardOf([...finished(7), done, helper(`h1`)]);
        expect(ids(lanes.cardsFor(`finished`))).not.toContain(`p`);
        selected.value = `h1`;
        expect(ids(lanes.cardsFor(`finished`))).toContain(`p`);
        expect(ids(lanes.trayFor(done)?.tail ?? [])).toEqual([`h1`]);
    });

    it(`walks a Shift+click range through the rows a tray draws, and not through the ones it folds`, () => {
        const settled = [helper(`h2`, { updatedAt: 2 }), helper(`h3`, { updatedAt: 1 })];
        const { lanes } = boardOf([parent, helper(`h1`, { status: `running`, startedAt: 2 }), ...settled, card(`after`)]);
        expect(ids(lanes.paneOrder.value)).toEqual([`p`, `h1`, `after`]);
        lanes.toggleTray(parent);
        expect(ids(lanes.paneOrder.value)).toEqual([`p`, `h1`, `h2`, `h3`, `after`]);
    });

    it(`files and brings back a card with its settled children, never one still working`, () => {
        const busy = helper(`h1`, { status: `running`, startedAt: 2 });
        const { lanes } = boardOf([parent, busy, helper(`h2`)]);
        expect(lanes.familyIds(parent)).toEqual([`p`, `h2`]);
        expect(lanes.familyIds(busy)).toEqual([`h1`]);
        expect(lanes.withFamilies([`p`, `h2`], (id) => [parent, busy].find((agent) => agent.id === id))).toEqual([`p`, `h2`]);
    });

    it(`clears a finished parent with its children, and neither a parent its live family lifted out of Finished nor a working one's`, () => {
        const finishedFamily = boardOf([parent, helper(`h1`), card(`done`), card(`d1`, { startedBy: `agent:done` })]);
        expect(finishedFamily.lanes.clearable.value.toSorted()).toEqual([`d1`, `done`]);
        const { lanes } = boardOf([
            card(`done`),
            card(`mid`, { startedBy: `agent:done` }),
            card(`busy`, { startedBy: `agent:mid`, status: `running`, startedAt: 2 }),
            card(`spent`, { startedBy: `agent:other`, status: `error`, failureCode: `rate_limit` }),
            card(`other`),
        ]);
        expect([ids(lanes.cardsFor(`active`)), ids(lanes.cardsFor(`attention`))]).toEqual([[`done`], [`other`]]);
        expect(lanes.clearable.value).toEqual([]);
    });

    it(`clears what the scope keeps on the board, and nobody else's`, () => {
        const [own, theirs] = [card(`own`), card(`theirs`)];
        expect(boardOf([own, theirs], { kept: [own] }).lanes.clearable.value).toEqual([`own`]);
        expect(boardOf([own, theirs]).lanes.clearable.value.toSorted()).toEqual([`own`, `theirs`]);
    });

    it(`hangs filed children under their filed parent in the archive, one row for the family`, () => {
        const filed = [card(`p`, { archivedAt: 9 }), helper(`h1`, { archivedAt: 8, status: `ready` }), helper(`h2`, { archivedAt: 7 })];
        const { lanes, view } = boardOf([], { archived: filed });
        view.value = { ...VIEW_START, archive: true };
        expect(ids(lanes.cardsFor(`finished`))).toEqual([`p`]);
        expect(lanes.archiveSize.value).toBe(1);
        expect(lanes.familyIds(filed[0]!)).toEqual([`p`, `h1`, `h2`]);
    });
});
